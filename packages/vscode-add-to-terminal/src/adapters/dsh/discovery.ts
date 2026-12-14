import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    API_ROUTES,
    isInfoResponse,
    isProtocolCompatible,
    parseDiscovery,
    PROTOCOL_VERSION,
    type BridgeDiscovery,
    type DshEdition,
} from '@add-to-terminal/protocol';
import { httpJson, HttpError } from './http';
import type { ExtensionSettingsPort } from '../../ports/settings';

const INFO_TIMEOUT_MS = 700;

export interface DshBridge {
    instanceId: string;
    url: string;
    token: string;
    edition: DshEdition;
    profile?: string;
    pluginVersion: string;
    updatedAt: number;
    configured: boolean;
}

export interface DiscoveryResult {
    bridge?: DshBridge;
    detail?: string;
    unavailable: boolean;
    /** A bridge endpoint answered, but not in a way this client can use. */
    fatal: boolean;
}

type ProbeFailureKind = 'unreachable' | 'auth' | 'incompatible';

interface ProbeFailure {
    kind: ProbeFailureKind;
    detail: string;
}

interface ProbeSuccess {
    bridge: DshBridge;
}

function stripTrailingSlash(value: string): string {
    return value.replace(/\/+$/u, '');
}

function isPidAlive(pid: number): boolean {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export function defaultDiscoveryRoot(): string {
    return path.join(os.tmpdir(), 'dsh-add-to-terminal');
}

export function instancesDirectory(root = defaultDiscoveryRoot()): string {
    return path.join(root, 'instances');
}

/** Read per-instance discovery files; legacy single-file records are ignored. */
export function readDiscoveryRecords(root = defaultDiscoveryRoot()): BridgeDiscovery[] {
    const directory = instancesDirectory(root);
    let names: string[];
    try {
        names = fs.readdirSync(directory).filter((name) => name.endsWith('.json'));
    } catch {
        return [];
    }
    const records: BridgeDiscovery[] = [];
    for (const name of names) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
        } catch {
            continue;
        }
        const record = parseDiscovery(parsed);
        if (record === undefined) continue;
        if (!isPidAlive(record.pid)) continue;
        records.push(record);
    }
    return records;
}

function editionRank(edition: DshEdition): number {
    switch (edition) {
        case 'desktop': return 0;
        case 'web': return 1;
        case 'cli': return 2;
        default: return 3;
    }
}

function isUnsentCode(error: unknown): boolean {
    return error instanceof HttpError
        && error.code !== undefined
        && ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error.code);
}

export class DshBridgeDirectory {
    private readonly root: string;

    constructor(
        private readonly settings: Pick<ExtensionSettingsPort, 'getDshUrl' | 'getDshToken'>,
        options: { discoveryRoot?: string } = {},
    ) {
        this.root = options.discoveryRoot ?? defaultDiscoveryRoot();
    }

    /**
     * Resolve the bridge to use. A pinned URL wins; otherwise every live
     * instance is probed and DSH Desktop is preferred over a browser host.
     */
    async resolve(): Promise<DiscoveryResult> {
        const configuredUrl = stripTrailingSlash(this.settings.getDshUrl());
        const records = readDiscoveryRecords(this.root);

        if (configuredUrl !== '') {
            const configuredToken = this.settings.getDshToken();
            const matching = records.find((record) => stripTrailingSlash(record.url) === configuredUrl);
            const token = configuredToken !== '' ? configuredToken : (matching ?? records[0])?.token;
            if (token === undefined || token === '') {
                return {
                    unavailable: false,
                    fatal: true,
                    detail: `已配置 DSH 地址 ${configuredUrl}，但没有桥接令牌；请设置 addToTerminal.dshToken 或保持发现目录可读。`,
                };
            }
            const probed = await this.probe(configuredUrl, token, 'configured');
            if ('failure' in probed) {
                return { unavailable: false, fatal: true, detail: probed.failure.detail };
            }
            return { bridge: probed.bridge, unavailable: false, fatal: false };
        }

        if (records.length === 0) {
            return {
                unavailable: true,
                fatal: false,
                detail: `未发现 DSH 桥接（${this.root}）。`,
            };
        }

        const probes = await Promise.all(records.map(async (record) => {
            const probe = await this.probe(stripTrailingSlash(record.url), record.token, record.instanceId, record);
            return { record, probe };
        }));

        const successes: DshBridge[] = [];
        const failures: ProbeFailure[] = [];
        for (const entry of probes) {
            if ('bridge' in entry.probe) successes.push(entry.probe.bridge);
            else failures.push(entry.probe.failure);
        }
        if (successes.length > 0) {
            successes.sort((a, b) =>
                editionRank(a.edition) - editionRank(b.edition)
                || b.updatedAt - a.updatedAt
                || a.instanceId.localeCompare(b.instanceId));
            return { bridge: successes[0], unavailable: false, fatal: false };
        }

        const serious = failures.find((failure) => failure.kind === 'auth' || failure.kind === 'incompatible');
        if (serious !== undefined) {
            return { unavailable: false, fatal: true, detail: serious.detail };
        }
        return {
            unavailable: true,
            fatal: false,
            detail: failures[0]?.detail ?? `无法连接 DSH（${this.root}）。`,
        };
    }

    private async probe(
        url: string,
        token: string,
        targetInstanceId: string,
        record?: BridgeDiscovery,
    ): Promise<ProbeSuccess | { failure: ProbeFailure }> {
        let response;
        try {
            response = await httpJson(`${url}${API_ROUTES.info}`, { method: 'GET', timeoutMs: INFO_TIMEOUT_MS });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { failure: { kind: 'unreachable', detail: `无法连接 DSH（${url}）：${message}` } };
        }

        if (response.status === 401 || response.status === 403) {
            return {
                failure: {
                    kind: 'auth',
                    detail: `DSH 拒绝了桥接请求（HTTP ${response.status}）：${url}。请确认 dsh-add-to-terminal 插件支持当前 DSH 版本。`,
                },
            };
        }
        if (response.status !== 200 || !isInfoResponse(response.json)) {
            return {
                failure: {
                    kind: 'incompatible',
                    detail: `DSH 桥接响应异常（HTTP ${response.status}）：${url}。`,
                },
            };
        }
        if (!isProtocolCompatible(response.json.protocol)) {
            return {
                failure: {
                    kind: 'incompatible',
                    detail: `DSH 插件协议不兼容（插件 ${response.json.pluginVersion}，协议 ${response.json.protocol}；需要协议 ${PROTOCOL_VERSION}）。`,
                },
            };
        }
        if (record !== undefined && response.json.instanceId !== record.instanceId) {
            return {
                failure: {
                    kind: 'incompatible',
                    detail: `DSH 实例身份不匹配：发现文件为 ${record.instanceId}，${url} 返回 ${response.json.instanceId}。`,
                },
            };
        }

        const info = response.json;
        return {
            bridge: {
                instanceId: info.instanceId,
                url,
                token,
                edition: info.edition,
                ...(info.profile !== undefined
                    ? { profile: info.profile }
                    : record?.profile !== undefined ? { profile: record.profile } : {}),
                pluginVersion: info.pluginVersion,
                updatedAt: record?.updatedAt ?? Date.now(),
                configured: targetInstanceId === 'configured',
            },
        };
    }
}

export { isUnsentCode };
