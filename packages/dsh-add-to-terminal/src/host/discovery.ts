import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    BRIDGE_ROUTE,
    DISCOVERY_SCHEMA,
    STALE_INSTANCE_MS,
    type BridgeDiscovery,
    type BridgeIdentity,
} from '@add-to-terminal/protocol';
import type { WebServerLike } from './model';

function isPidAlive(pid: number): boolean {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function urlHost(host: string): string {
    return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function writeJsonAtomic(file: string, payload: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
        fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(temporary, file);
        try { fs.chmodSync(file, 0o600); } catch { /* best effort on Windows */ }
    } catch (error) {
        try { fs.rmSync(temporary, { force: true }); } catch { /* best effort */ }
        throw error;
    }
}

export function defaultDiscoveryRoot(): string {
    return path.join(os.tmpdir(), 'dsh-add-to-terminal');
}

/** Atomic per-instance discovery records; old single-file bridge.json is gone. */
export class DiscoveryStore {
    readonly root: string;
    readonly instancesDirectory: string;
    readonly file: string;

    constructor(root: string, private readonly instanceId: string) {
        this.root = root;
        this.instancesDirectory = path.join(root, 'instances');
        this.file = path.join(this.instancesDirectory, `${instanceId}.json`);
    }

    private buildPayload(
        identity: BridgeIdentity,
        token: string,
        startedAt: number,
        webServer: WebServerLike,
    ): BridgeDiscovery {
        const port = Number(webServer.port ?? 0);
        const protocol = webServer.protocol === 'https:' ? 'https:' : 'http:';
        const host = webServer.host === '0.0.0.0' ? '127.0.0.1' : (webServer.host ?? '127.0.0.1');
        return {
            schema: DISCOVERY_SCHEMA,
            protocol: identity.protocol,
            instanceId: this.instanceId,
            edition: identity.edition,
            ...(identity.profile === undefined ? {} : { profile: identity.profile }),
            ...(identity.label === undefined ? {} : { label: identity.label }),
            url: `${protocol}//${urlHost(host)}:${port}`,
            port,
            host,
            token,
            route: BRIDGE_ROUTE,
            pid: process.pid,
            startedAt,
            updatedAt: Date.now(),
            pluginVersion: identity.pluginVersion,
        };
    }

    publish(
        identity: BridgeIdentity,
        token: string,
        startedAt: number,
        webServer: WebServerLike,
    ): void {
        const payload = this.buildPayload(identity, token, startedAt, webServer);
        writeJsonAtomic(this.file, payload);
    }

    /** Remove a crashed instance's file once its pid is gone and it is stale. */
    prune(): void {
        let names: string[];
        try {
            names = fs.readdirSync(this.instancesDirectory).filter((name) => name.endsWith('.json'));
        } catch {
            return;
        }
        for (const name of names) {
            const file = path.join(this.instancesDirectory, name);
            if (file === this.file) continue;
            try {
                const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid?: unknown; updatedAt?: unknown };
                const pid = Number(parsed.pid);
                const updatedAt = Number(parsed.updatedAt);
                if (isPidAlive(pid)) continue;
                if (Number.isFinite(updatedAt) && Date.now() - updatedAt < STALE_INSTANCE_MS) continue;
                fs.rmSync(file, { force: true });
            } catch {
                // Unreadable or foreign: the extension ignores it.
            }
        }
    }

    remove(): void {
        try { fs.rmSync(this.file, { force: true }); } catch { /* best effort */ }
    }
}
