import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** Outcome of one delivery attempt, ready to show to the user. */
export interface SinkResult {
    ok: boolean;
    detail: string;
    /**
     * The push reached DSH but the page never confirmed the draft write.
     * Retrying through another destination could duplicate the reference, so
     * callers must not silently fall back.
     */
    uncertain?: boolean;
    /**
     * DSH is simply not in play: no bridge discovered, or no page open. This is
     * the normal state for a terminal-only user, so callers fall back quietly
     * instead of reporting a failure.
     */
    unavailable?: boolean;
}

export interface Sink {
    send(...args: never[]): Promise<SinkResult>;
}

/** Route prefix owned by the DSH-side bridge plugin. */
const ROUTE = '/dsh-add-to-terminal';
const TOKEN_HEADER = 'x-dsh-bridge-token';
/** Remembered target: `{ bridgeId, tabId }`, so two DSH hosts never get mixed up. */
export const TARGET_KEY = 'addToTerminal.dshTarget';
/** Pre-0.6 target state (a bare tabId); migrated on first read and then dropped. */
const LEGACY_TARGET_KEY = 'addToTerminal.dshTargetTabId';
/**
 * Set when the user explicitly disconnects DSH for this workspace: references
 * then go straight to the terminal, without probing the bridge at all.
 */
export const DISCONNECTED_KEY = 'addToTerminal.dshDisconnected';
export const TARGETS_COMMAND = 'addToTerminal.connectTarget';
export const DISCONNECT_COMMAND = 'addToTerminal.disconnectTarget';
export const OPEN_DSH_COMMAND = 'addToTerminal.openDsh';

/** Which DSH surface hosts a bridge. */
export type DshEdition = 'desktop' | 'web' | 'cli' | 'unknown';

/** One running DSH host discovered through its instance file. */
export interface BridgeInfo {
    /** Instance id from the discovery file; `configured` for `dshUrl` overrides. */
    id: string;
    url: string;
    token: string;
    edition: DshEdition;
    profile?: string;
    pluginVersion?: string;
}

/** One connected DSH page (a browser tab, or the DSH Desktop window). */
export interface DshTarget {
    tabId: string;
    label?: string;
    writable?: boolean;
    sessionId?: string | null;
    edition?: DshEdition;
    client?: string | null;
    stage?: string | null;
    note?: string | null;
    focused?: boolean;
    connectedAt?: number;
    lastFocusAt?: number;
}

/** A target plus the bridge that reported it. */
export interface TargetRef {
    bridge: BridgeInfo;
    target: DshTarget;
    /** Stable identity for remembering the target: `${bridge.id}::${tabId}`. */
    key: string;
}

/** Where a delivery should go; a bare tabId keeps pre-0.6 callers working. */
export interface TargetLocator {
    tabId: string;
    bridgeId?: string;
}

/** What listing targets learned, including bridges with no page open. */
export interface TargetList {
    ok: boolean;
    bridges: BridgeInfo[];
    targets: TargetRef[];
    detail?: string;
    unavailable: boolean;
}

const DEFAULT_TIMEOUTS = { ping: 700, targets: 1200, context: 800, push: 4000 } as const;

// --------------------------------------------------------------- discovery --

/** Directory the bridge publishes itself in. */
export function bridgeDirectory(): string {
    return path.join(os.tmpdir(), 'dsh-add-to-terminal');
}

/** Legacy single discovery file (still written by 0.2.x and found by old extensions). */
export function bridgeFilePath(): string {
    return path.join(bridgeDirectory(), 'bridge.json');
}

/** Per-instance discovery files: one per running DSH host. */
export function instancesDirectory(): string {
    return path.join(bridgeDirectory(), 'instances');
}

function asEdition(value: unknown): DshEdition {
    return value === 'desktop' || value === 'web' || value === 'cli' || value === 'unknown' ? value : 'unknown';
}

function parseDiscovery(file: string): BridgeInfo | undefined {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        const url = typeof parsed.url === 'string' ? parsed.url.replace(/\/+$/, '') : '';
        const token = typeof parsed.token === 'string' ? parsed.token : '';
        if (url === '' || token === '') return undefined;
        const instanceId = typeof parsed.instanceId === 'string' && parsed.instanceId !== '' ? parsed.instanceId : `legacy:${token.slice(0, 8)}`;
        return {
            id: instanceId,
            url,
            token,
            edition: asEdition(parsed.edition),
            ...(typeof parsed.profile === 'string' && parsed.profile !== '' ? { profile: parsed.profile } : {}),
            ...(typeof parsed.pluginVersion === 'string' ? { pluginVersion: parsed.pluginVersion } : {}),
        };
    } catch {
        // Missing, half-written or foreign JSON: not a bridge.
        return undefined;
    }
}

/**
 * Every bridge this machine has published, de-duplicated by URL+token. Files
 * are the fast path; reachability is proven separately by {@link discoverBridges}.
 */
export function readBridgeInfos(): BridgeInfo[] {
    const found: BridgeInfo[] = [];
    const seen = new Set<string>();
    const add = (info: BridgeInfo | undefined): void => {
        if (info === undefined) return;
        const key = `${info.url}|${info.token}`;
        if (seen.has(key)) return;
        seen.add(key);
        found.push(info);
    };

    try {
        const entries = fs.readdirSync(instancesDirectory()).filter((name) => name.endsWith('.json'));
        for (const name of entries) add(parseDiscovery(path.join(instancesDirectory(), name)));
    } catch {
        // No instances directory: a pre-0.3 bridge only wrote the legacy file.
    }
    add(parseDiscovery(bridgeFilePath()));
    return found;
}

/** First discovered bridge (kept for callers that only need the legacy behaviour). */
export function readBridgeInfo(): BridgeInfo | undefined {
    return readBridgeInfos()[0];
}

/** A bridge pinned by `addToTerminal.dshUrl` / `dshToken`, when configured. */
export function configuredBridge(): BridgeInfo | undefined {
    const config = vscode.workspace.getConfiguration('addToTerminal');
    const url = (config.get<string>('dshUrl', '') ?? '').trim();
    if (url === '') return undefined;
    const token = (config.get<string>('dshToken', '') ?? '').trim();
    const discovered = readBridgeInfos()[0];
    const resolved = token !== '' ? token : discovered?.token;
    if (resolved === undefined || resolved === '') return undefined;
    return { id: 'configured', url: url.replace(/\/+$/, ''), token: resolved, edition: 'unknown' };
}

/**
 * Endpoint resolution kept for callers that only want "the" bridge: the
 * configured override wins, otherwise the first published instance. New code
 * uses {@link discoverBridges} / {@link listTargets} so several DSH hosts can
 * coexist.
 */
export function resolveBridge(): BridgeInfo | undefined {
    return configuredBridge() ?? readBridgeInfos()[0];
}

function isPidAlive(pid: unknown): boolean {
    const value = Number(pid);
    if (!Number.isSafeInteger(value) || value <= 0) return true; // Unknown: don't filter.
    try {
        process.kill(value, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

/** Cheap file-level filter: skip an instance whose host process already exited. */
function looksLive(info: BridgeInfo, file: string): boolean {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid?: unknown };
        return isPidAlive(parsed.pid);
    } catch {
        return true;
    }
}

/** Confirm a bridge answers and take its identity from `/ping`. */
async function probeBridge(info: BridgeInfo, file?: string): Promise<BridgeInfo | undefined> {
    if (file !== undefined && !looksLive(info, file)) return undefined;
    try {
        const answered = await httpJson(`${info.url}${ROUTE}/ping`, { method: 'GET', timeoutMs: DEFAULT_TIMEOUTS.ping });
        if (answered.status !== 200 || answered.json?.bridge !== 'dsh-add-to-terminal') return undefined;
        const payload = answered.json as Record<string, unknown>;
        return {
            ...info,
            id: typeof payload.instanceId === 'string' && payload.instanceId !== '' ? payload.instanceId : info.id,
            edition: asEdition(payload.edition),
            ...(typeof payload.profile === 'string' && payload.profile !== '' ? { profile: payload.profile } : {}),
            ...(typeof payload.pluginVersion === 'string' ? { pluginVersion: payload.pluginVersion } : {}),
        };
    } catch {
        return undefined;
    }
}

/**
 * Bridges that are reachable right now. The configured override pins exactly
 * one; otherwise every published instance is probed in parallel so one dead
 * DSH cannot slow the others down.
 */
export async function discoverBridges(): Promise<{ bridges: BridgeInfo[]; detail?: string; unavailable: boolean }> {
    const pinned = configuredBridge();
    if (pinned !== undefined) {
        const alive = await probeBridge(pinned);
        return alive === undefined
            ? { bridges: [], unavailable: true, detail: `无法连接 DSH（${pinned.url}）：配置的地址没有应答。` }
            : { bridges: [alive], unavailable: false };
    }

    const instances = instancesDirectory();
    let files: string[] = [];
    try {
        files = fs.readdirSync(instances)
            .filter((name) => name.endsWith('.json'))
            .map((name) => path.join(instances, name));
    } catch {
        // No per-instance directory.
    }
    const legacy = bridgeFilePath();
    if (files.length === 0) {
        if (!fs.existsSync(legacy)) {
            return {
                bridges: [],
                unavailable: true,
                detail: `未发现 DSH 桥接（${bridgeDirectory()}）—— 引用会直接发到终端。`,
            };
        }
        files = [legacy];
    } else if (fs.existsSync(legacy)) {
        files.push(legacy);
    }

    const candidates: { info: BridgeInfo; file: string }[] = [];
    const seen = new Set<string>();
    for (const file of files) {
        const info = parseDiscovery(file);
        if (info === undefined) continue;
        const key = `${info.url}|${info.token}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ info, file });
    }
    if (candidates.length === 0) {
        return { bridges: [], unavailable: true, detail: `DSH 桥接发现文件不可读（${bridgeDirectory()}）。` };
    }

    const probed = await Promise.all(candidates.map((entry) => probeBridge(entry.info, entry.file)));
    const bridges: BridgeInfo[] = [];
    const ids = new Set<string>();
    for (const info of probed) {
        if (info === undefined || ids.has(info.id)) continue;
        ids.add(info.id);
        bridges.push(info);
    }
    if (bridges.length === 0) {
        return {
            bridges: [],
            unavailable: true,
            detail: `无法连接 DSH（${candidates.map((entry) => entry.info.url).join('、')}）：进程可能已退出。`,
        };
    }
    return { bridges, unavailable: false };
}

// ------------------------------------------------------------------- http ----

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function httpJson(
    url: string,
    options: { method: string; token?: string; body?: unknown; timeoutMs: number }
): Promise<{ status: number; json?: any }> {
    return new Promise((resolve, reject) => {
        let target: URL;
        try {
            target = new URL(url);
        } catch {
            reject(new Error(`无效的 DSH 地址：${url}`));
            return;
        }
        if (target.protocol !== 'http:') {
            reject(new Error(`暂不支持的协议：${target.protocol}`));
            return;
        }
        const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8');
        const headers: Record<string, string | number> = {};
        if (options.token) {
            headers[TOKEN_HEADER] = options.token;
        }
        if (payload) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = payload.length;
        }
        const request = http.request(
            {
                hostname: target.hostname,
                port: target.port === '' ? 80 : Number(target.port),
                path: `${target.pathname}${target.search}`,
                method: options.method,
                headers,
                timeout: options.timeoutMs,
            },
            (response) => {
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json: any;
                    try {
                        json = JSON.parse(text);
                    } catch {
                        json = undefined;
                    }
                    resolve({ status: response.statusCode ?? 0, json });
                });
            }
        );
        request.on('timeout', () => request.destroy(new Error('请求超时')));
        request.on('error', reject);
        if (payload) {
            request.write(payload);
        }
        request.end();
    });
}

/** Every connected page, tagged with the bridge that reported it. */
export async function listTargets(): Promise<TargetList> {
    const discovered = await discoverBridges();
    if (discovered.bridges.length === 0) {
        return { ok: false, bridges: [], targets: [], unavailable: discovered.unavailable, detail: discovered.detail };
    }

    const results = await Promise.all(discovered.bridges.map(async (bridge) => {
        try {
            const listed = await httpJson(`${bridge.url}${ROUTE}/targets`, { method: 'GET', token: bridge.token, timeoutMs: DEFAULT_TIMEOUTS.targets });
            if (listed.status === 401) {
                return { bridge, targets: [] as DshTarget[], problem: `DSH 桥接令牌不匹配（${bridge.url}；bridge.json 可能已过期）。`, fatal: true };
            }
            if (listed.status !== 200 || listed.json?.ok !== true) {
                return { bridge, targets: [] as DshTarget[], problem: `DSH 桥接响应异常（HTTP ${listed.status}）。`, fatal: true };
            }
            const targets = Array.isArray(listed.json.targets) ? (listed.json.targets as DshTarget[]) : [];
            const edition = asEdition(listed.json?.bridge?.edition);
            const enriched = edition === 'unknown' ? bridge : { ...bridge, edition };
            return { bridge: enriched, targets, problem: undefined, fatal: false };
        } catch (error) {
            return { bridge, targets: [] as DshTarget[], problem: `无法连接 DSH（${bridge.url}）：${messageOf(error)}`, fatal: false };
        }
    }));

    const bridges = results.map((entry) => entry.bridge);
    const targets: TargetRef[] = [];
    for (const entry of results) {
        for (const target of entry.targets) {
            const edition = target.edition ?? entry.bridge.edition;
            targets.push({
                bridge: entry.bridge,
                target: { ...target, edition },
                key: `${entry.bridge.id}::${target.tabId}`,
            });
        }
    }
    const problem = results.map((entry) => entry.problem).find((value) => value !== undefined);
    const fatal = results.some((entry) => entry.fatal);
    return { ok: problem === undefined, bridges, targets, detail: problem, unavailable: targets.length === 0 && !fatal };
}

// ------------------------------------------------------------- remembered ----

/** The target remembered for this workspace, with the old bare-tabId state migrated. */
export function readRememberedTarget(context: vscode.ExtensionContext): { bridgeId?: string; tabId: string } | undefined {
    const stored = context.workspaceState.get<{ bridgeId?: unknown; tabId?: unknown }>(TARGET_KEY);
    if (stored !== undefined && typeof stored.tabId === 'string' && stored.tabId !== '') {
        return {
            ...(typeof stored.bridgeId === 'string' && stored.bridgeId !== '' ? { bridgeId: stored.bridgeId } : {}),
            tabId: stored.tabId,
        };
    }
    const legacy = context.workspaceState.get<string>(LEGACY_TARGET_KEY);
    if (typeof legacy === 'string' && legacy !== '') {
        return { tabId: legacy };
    }
    return undefined;
}

/** Persist the target for this workspace and retire the pre-0.6 key. */
export async function rememberTarget(context: vscode.ExtensionContext, target: { bridgeId: string; tabId: string }): Promise<void> {
    await context.workspaceState.update(TARGET_KEY, { bridgeId: target.bridgeId, tabId: target.tabId });
    /* Retire the pre-0.6 key so it can never resurrect a stale target. */
    await context.workspaceState.update(LEGACY_TARGET_KEY, undefined);
}

/** Sends text to a terminal without executing it (existing behaviour). */
export class TerminalSink {
    private lastActiveTerminal: vscode.Terminal | undefined;

    constructor(context: vscode.ExtensionContext) {
        context.subscriptions.push(
            vscode.window.onDidChangeActiveTerminal((terminal) => {
                this.lastActiveTerminal = terminal;
            }),
            vscode.window.onDidCloseTerminal((terminal) => {
                if (this.lastActiveTerminal === terminal) {
                    this.lastActiveTerminal = undefined;
                }
            })
        );
    }

    private resolveTerminal(): vscode.Terminal {
        if (this.lastActiveTerminal) {
            return this.lastActiveTerminal;
        }
        const activeTerminal = vscode.window.activeTerminal;
        if (activeTerminal) {
            return activeTerminal;
        }
        const terminals = vscode.window.terminals;
        if (terminals.length > 0) {
            return terminals[terminals.length - 1];
        }
        return vscode.window.createTerminal('Add to Terminal');
    }

    async send(text: string): Promise<SinkResult> {
        try {
            const terminal = this.resolveTerminal();
            terminal.show();
            terminal.sendText(text, false);
            return { ok: true, detail: '已发送到终端' };
        } catch (error) {
            return { ok: false, detail: `发送到终端失败：${messageOf(error)}` };
        }
    }
}

// ----------------------------------------------------------------- focus ----

/**
 * Bring the DSH Desktop window to the front. `dsh://open` is the shell's own
 * single-instance activation URL (it focuses the primary window, and starts
 * the application when it is not running); it carries no payload.
 */
export async function focusDesktop(): Promise<boolean> {
    try {
        const opened = await vscode.env.openExternal(vscode.Uri.parse('dsh://open'));
        if (opened !== false) return true;
    } catch {
        // Fall through to the platform launcher.
    }
    const command = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', 'dsh://open']]
        : process.platform === 'darwin' ? ['open', ['dsh://open']]
            : ['xdg-open', ['dsh://open']];
    try {
        execFile(command[0] as string, command[1] as string[], { windowsHide: true }, () => undefined);
        return true;
    } catch {
        return false;
    }
}

/** Bring the right surface forward after a delivery: window or browser tab. */
async function focusSurface(bridge: BridgeInfo): Promise<void> {
    if (bridge.edition === 'desktop') {
        await focusDesktop();
        return;
    }
    // Bare origin only: a fragment would make the browser open ANOTHER tab.
    void vscode.env.openExternal(vscode.Uri.parse(bridge.url)).then(undefined, () => undefined);
}

// ------------------------------------------------------------------- sink ----

/**
 * Delivers text into the composer draft of a DSH page: discovers the running
 * bridges (DSH Desktop and/or DSH Web, possibly at once), picks the target page
 * — explicitly or by the remembered/focused rules — asks that bridge for the
 * page's session cwd (so relative references are only used when they resolve),
 * then pushes the rendered text to the instance that owns the page.
 */
export class DshSink {
    constructor(private readonly context: vscode.ExtensionContext) {}

    private config() {
        return vscode.workspace.getConfiguration('addToTerminal');
    }

    /** True when the user disconnected DSH for this workspace (terminal-only). */
    isDisconnected(): boolean {
        return this.context.workspaceState.get<boolean>(DISCONNECTED_KEY) === true;
    }

    /** Disconnect (`true`) or reconnect (`false`); disconnecting also drops the remembered target. */
    async setDisconnected(value: boolean): Promise<void> {
        await this.context.workspaceState.update(DISCONNECTED_KEY, value);
        if (value) {
            await this.context.workspaceState.update(TARGET_KEY, undefined);
            await this.context.workspaceState.update(LEGACY_TARGET_KEY, undefined);
        }
    }

    /** The target remembered for this workspace, if any. */
    remembered(): { bridgeId?: string; tabId: string } | undefined {
        return readRememberedTarget(this.context);
    }

    private chooseTarget(targets: TargetRef[]): { ref: TargetRef } | { error: string } {
        if (targets.length === 0) {
            return { error: '没有打开的 DSH 页面。' };
        }
        const remembered = this.remembered();
        const rememberedRef = remembered === undefined
            ? undefined
            : targets.find((ref) => ref.target.tabId === remembered.tabId
                && (remembered.bridgeId === undefined || ref.bridge.id === remembered.bridgeId));
        if (rememberedRef !== undefined && rememberedRef.target.writable !== false) {
            return { ref: rememberedRef };
        }
        const writable = targets.filter((ref) => ref.target.writable !== false);
        if (writable.length === 1) {
            return { ref: writable[0] };
        }
        if (writable.length > 1) {
            const sorted = writable
                .slice()
                .sort((a, b) => ((b.target.lastFocusAt ?? 0) - (a.target.lastFocusAt ?? 0))
                    || ((b.target.connectedAt ?? 0) - (a.target.connectedAt ?? 0)));
            return { ref: sorted[0] };
        }
        if (targets.length === 1) {
            return { ref: targets[0] };
        }
        return { error: '当前没有可写入的 DSH 页面（都停在无输入框的界面）。' };
    }

    private reasonText(reason: unknown): string {
        switch (reason) {
            case 'no-page':
                return '没有打开的 DSH 页面。';
            case 'no-writable-page':
                return '当前没有可写入的 DSH 页面（都停在无输入框的界面）。';
            case 'not-connected':
                return '目标 DSH 页面已断开。';
            case 'not-writable':
                return '目标 DSH 页面当前没有输入框（未选择会话或正在提交）。';
            case 'no-ack':
                return '已推送到 DSH，但未收到插入确认（页面可能正在提交）。';
            case 'insert-failed':
                return 'DSH 输入框拒绝了这次插入。';
            case 'wrong-instance':
                return '目标 DSH 页面属于另一个 DSH 实例（宿主可能已重启）。';
            case 'text-too-long':
                return '内容过长，DSH 桥接已拒绝。';
            default:
                return `DSH 投递被拒绝（${String(reason ?? 'unknown')}）。`;
        }
    }

    /** Resolve one explicit target; a stale tabId must never fall back to another page. */
    private async resolveTarget(locator: TargetLocator): Promise<{ ref: TargetRef } | { error: string; unavailable?: boolean }> {
        const discovered = await discoverBridges();
        if (discovered.bridges.length === 0) {
            return { error: discovered.detail ?? 'DSH 不可用。', unavailable: true };
        }
        const bridge = locator.bridgeId === undefined
            ? discovered.bridges[0]
            : discovered.bridges.find((entry) => entry.id === locator.bridgeId);
        if (bridge === undefined) {
            return { error: '目标 DSH 页面所属的 DSH 实例已断开。' };
        }
        try {
            const listed = await httpJson(`${bridge.url}${ROUTE}/targets`, { method: 'GET', token: bridge.token, timeoutMs: DEFAULT_TIMEOUTS.targets });
            if (listed.status === 401) {
                return { error: 'DSH 桥接令牌不匹配（bridge.json 可能已过期）。' };
            }
            if (listed.status !== 200 || listed.json?.ok !== true) {
                return { error: `DSH 桥接响应异常（HTTP ${listed.status}）。` };
            }
            const targets = Array.isArray(listed.json.targets) ? (listed.json.targets as DshTarget[]) : [];
            const target = targets.find((entry) => entry.tabId === locator.tabId);
            if (target === undefined) {
                return { error: '目标 DSH 页面已断开（不再出现在桥接列表里）。' };
            }
            const edition = asEdition(listed.json?.bridge?.edition) === 'unknown'
                ? bridge.edition
                : asEdition(listed.json?.bridge?.edition);
            const resolvedBridge: BridgeInfo = { ...bridge, edition };
            return { ref: { bridge: resolvedBridge, target, key: `${resolvedBridge.id}::${target.tabId}` } };
        } catch (error) {
            return { error: `无法连接 DSH（${bridge.url}）：${messageOf(error)}`, unavailable: true };
        }
    }

    async send(render: (cwd: string | undefined) => string, options: { target?: TargetLocator } = {}): Promise<SinkResult> {
        let ref: TargetRef;
        if (options.target !== undefined) {
            const resolved = await this.resolveTarget(options.target);
            if ('error' in resolved) {
                return { ok: false, detail: resolved.error, unavailable: resolved.unavailable === true };
            }
            ref = resolved.ref;
        } else {
            const listed = await listTargets();
            if (!listed.ok && listed.targets.length === 0) {
                return { ok: false, unavailable: listed.unavailable, detail: listed.detail ?? '没有打开的 DSH 页面。' };
            }
            if (listed.targets.length === 0) {
                return { ok: false, unavailable: true, detail: listed.detail ?? '没有打开的 DSH 页面。' };
            }
            const chosen = this.chooseTarget(listed.targets);
            if ('error' in chosen) {
                return { ok: false, detail: chosen.error };
            }
            ref = chosen.ref;
        }

        const { bridge, target } = ref;
        let cwd: string | undefined;
        try {
            const context = await httpJson(
                `${bridge.url}${ROUTE}/context?tabId=${encodeURIComponent(target.tabId)}`,
                { method: 'GET', token: bridge.token, timeoutMs: DEFAULT_TIMEOUTS.context }
            );
            if (context.status === 200 && typeof context.json?.cwd === 'string') {
                cwd = context.json.cwd;
            }
        } catch {
            cwd = undefined;
        }

        const text = render(cwd);
        if (text.trim() === '') {
            return { ok: false, detail: '没有可投递的内容。' };
        }
        const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

        let pushed: { status: number; json?: any };
        try {
            pushed = await httpJson(`${bridge.url}${ROUTE}/push`, {
                method: 'POST',
                token: bridge.token,
                timeoutMs: DEFAULT_TIMEOUTS.push,
                body: {
                    ...(bridge.id === 'configured' ? {} : { instanceId: bridge.id }),
                    tabId: target.tabId,
                    text,
                    nonce,
                },
            });
        } catch (error) {
            return { ok: false, detail: `投递失败：${messageOf(error)}` };
        }

        const json = pushed.json;
        if (pushed.status === 200 && json?.ok === true && json.delivered === true) {
            await rememberTarget(this.context, { bridgeId: bridge.id, tabId: target.tabId });
            if (this.config().get<boolean>('dshFocus', false)) {
                void focusSurface(bridge).then(undefined, () => undefined);
            }
            const label = typeof json.label === 'string' && json.label !== '' ? json.label : target.label ?? target.tabId;
            return { ok: true, detail: `已插入 ${editionText(bridge.edition)}输入框（${label}）` };
        }
        const reason = json?.reason;
        return {
            ok: false,
            detail: this.reasonText(reason),
            uncertain: reason === 'no-ack',
            /* The page closed between the listing and the push: still "not in play". */
            unavailable: reason === 'no-page',
        };
    }
}

/** `桌面版` / `网页版` / `DSH` —— used in user-facing copy. */
export function editionText(edition: DshEdition | undefined): string {
    switch (edition) {
        case 'desktop':
            return 'DSH 桌面版';
        case 'web':
            return 'DSH 网页版';
        case 'cli':
            return 'DSH';
        default:
            return 'DSH';
    }
}
