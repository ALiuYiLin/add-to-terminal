/**
 * dsh-add-to-terminal — Host half (TypeScript source).
 *
 * A loopback-only rendezvous between the "Add to Terminal" VS Code extension
 * and every open DSH page — a browser tab (DSH Web) or the window of DSH
 * Desktop, whose page runs on the internal `dsh-app://app` origin and reaches
 * this server through the Electron shell's request forwarding:
 *
 *   VS Code extension --POST /push--> this plugin --SSE--> DSH page
 *                                                        (writes the
 *                                                         composer draft)
 *
 * Discovery: each running DSH host publishes itself in
 *   <os.tmpdir()>/dsh-add-to-terminal/instances/<instanceId>.json
 * with its URL, bearer token, edition (`desktop` | `web`), profile and pid, so
 * the extension can tell several hosts apart (DSH Desktop + `dsh web` can run
 * side by side). A legacy `bridge.json` next to it is still maintained for
 * older extension versions; it is never stolen from another live instance.
 *
 * Endpoints (all under `/dsh-add-to-terminal`):
 *   GET  /ping      any: "is the bridge behind this URL?" plus this instance's
 *                   identity (used by the page half before it opens a stream,
 *                   and by the extension to label discovered bridges)
 *   GET  /targets   extension: list connected pages           (token)
 *   GET  /context   extension: the target page's session cwd   (token)
 *   POST /push      extension: deliver text to one page        (token)
 *   GET  /stream    page: SSE connection for one tab
 *   POST /present   page: report label / writability / focus / edition
 *   POST /ack       page: confirm the draft write
 *
 * Trust model: the Web server carries no authentication or origin policy of
 * its own, so this route owns both. Extension endpoints require the bearer
 * token and reject any request that carries an `Origin` (a browser could
 * otherwise post cross-origin without a preflight). Page endpoints require a
 * same-origin request; DSH Desktop forwards them with no `Origin` at all, so
 * the same rule covers both editions. Nothing here can submit a prompt: the
 * page only writes the draft, exactly like typing.
 *
 * Boot reliability: only `webServer` is a hard dependency, so the routes go up
 * as early as possible; the session query service is optional and only read
 * for the advisory `/context` answer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';

const ROUTE = '/dsh-add-to-terminal';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 20_000;
const ACK_TIMEOUT_MS = 2500;
const SSE_PING_MS = 25_000;
const TOKEN_HEADER = 'x-dsh-bridge-token';
/** Discovery schema: 1 = single legacy file, 2 = per-instance files + legacy. */
const SCHEMA = 2;
const FALLBACK_PLUGIN_VERSION = '0.3.0';
/** A dead instance's file is only pruned once it is also this old. */
const STALE_INSTANCE_MS = 7 * 24 * 60 * 60 * 1000;

/** Which DSH surface hosts this bridge. */
type DshEdition = 'desktop' | 'web' | 'cli' | 'unknown';

interface BridgeConfig {
    /** Force the edition instead of detecting it (desktop hosts set no marker of their own beyond the env). */
    edition?: DshEdition;
    /** Override the legacy discovery path; the instance directory follows its parent. Tests use this. */
    bridgeFile?: string;
    /** Optional human label surfaced by /ping and the discovery file. */
    label?: string;
}

interface Identity {
    bridge: 'dsh-add-to-terminal';
    schema: number;
    instanceId: string;
    edition: DshEdition;
    profile?: string;
    label?: string;
    pid: number;
    pluginVersion: string;
    route: string;
    time: number;
}

interface Connection {
    tabId: string;
    res: ServerResponse;
    label: string;
    writable: boolean;
    sessionId: string | null;
    /** Edition the page reported (falls back to this host's edition). */
    edition: DshEdition;
    /** Client build the page reported, for diagnosis. */
    client: string | null;
    /** How far the page's client half got, for diagnosis. */
    stage: string | null;
    /** Last client-side problem reported by the page, for remote diagnosis. */
    note: string | null;
    focused: boolean;
    connectedAt: number;
    lastFocusAt: number;
    closed: boolean;
}

interface PendingAck {
    finish(payload: Record<string, unknown>): void;
    tabId: string;
}

interface WebRoute {
    kind: 'exact' | 'prefix';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
}

interface WebServerLike {
    readonly port?: number;
    readonly host?: string;
    register(route: WebRoute): () => void;
}

interface SessionQueryLike {
    filterSessions(filters: readonly unknown[], signal?: AbortSignal): Promise<ReadonlyArray<{ header?: { cwd?: string } }>>;
}

interface CordisContext {
    get(name: string): unknown;
    effect(callback: () => () => void, label?: string): unknown;
}

export const name = 'dsh-add-to-terminal';

/** Package version stamped into discovery and /ping; falls back when the manifest is unreadable. */
function pluginVersion(): string {
    try {
        const manifest = createRequire(import.meta.url)('../package.json') as { version?: unknown };
        return typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : FALLBACK_PLUGIN_VERSION;
    } catch {
        return FALLBACK_PLUGIN_VERSION;
    }
}

const PLUGIN_VERSION = pluginVersion();

/**
 * DSH Desktop forks its host process from Electron's Node mode, and the fork
 * entry is always `.../dsh-desktop-host/lib/index.js`. That entry path is the
 * reliable marker: `ELECTRON_RUN_AS_NODE` alone is too weak because anything
 * the shell spawns in Node mode inherits it (a plain `node` run inside the
 * desktop process tree included). `.send`/`.connected` cover a rewritten entry
 * path, since the desktop host is the only DSH host started over IPC.
 */
function detectEdition(config: BridgeConfig | undefined): DshEdition {
    if (config?.edition !== undefined) return config.edition;
    const fromEnv = process.env.DSH_ADD_TO_TERMINAL_EDITION;
    if (fromEnv === 'desktop' || fromEnv === 'web' || fromEnv === 'cli' || fromEnv === 'unknown') return fromEnv;
    const entry = process.argv[1] ?? '';
    if (/[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/u.test(entry)) return 'desktop';
    if (typeof process.send === 'function' && process.connected === true) return 'desktop';
    return 'web';
}

/** The profile name when the host was started from `<DSH_HOME>/profiles/<name>`. */
function detectProfile(): string | undefined {
    try {
        const cwd = process.cwd();
        return path.basename(path.dirname(cwd)) === 'profiles' ? path.basename(cwd) : undefined;
    } catch {
        return undefined;
    }
}

/** Whether another process with this pid still exists (EPERM means "exists, not ours"). */
function isPidAlive(pid: number): boolean {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export function apply(ctx: CordisContext, config?: BridgeConfig): void {
    const resolved = ctx.get('webServer') as WebServerLike | undefined;
    if (resolved === undefined) {
        console.warn('[dsh-add-to-terminal] webServer service unavailable; bridge disabled');
        return;
    }
    // Non-optional alias so nested helpers type-check on older TS narrowing rules.
    const webServer: WebServerLike = resolved;
    /**
     * The optional session query service, resolved per request: it is not a
     * hard dependency, so it may appear after this row is applied.
     */
    function sessionQueryService(): SessionQueryLike | undefined {
        return ctx.get('sessionQuery') as SessionQueryLike | undefined;
    }

    const token = crypto.randomBytes(24).toString('hex');
    const instanceId = crypto.randomUUID();
    const edition = detectEdition(config);
    const profile = detectProfile();
    const startedAt = Date.now();
    const connections = new Map<string, Connection>();
    const pendingAcks = new Map<string, PendingAck>();
    // Overridable so a test run can never clobber a live instance's discovery file.
    const legacyFile = config?.bridgeFile
        ?? process.env.DSH_ADD_TO_TERMINAL_BRIDGE_FILE
        ?? path.join(os.tmpdir(), 'dsh-add-to-terminal', 'bridge.json');
    const discoveryRoot = path.dirname(legacyFile);
    const instancesDir = path.join(discoveryRoot, 'instances');
    const instanceFile = path.join(instancesDir, `${instanceId}.json`);
    let pingTimer: NodeJS.Timeout | null = null;
    let discoveryTimer: NodeJS.Timeout | null = null;
    let discoveryRetry: NodeJS.Timeout | null = null;
    let published = false;
    let stopped = false;

    // ------------------------------------------------------------- helpers --

    function sendJson(res: ServerResponse, status: number, payload: unknown): void {
        const body = Buffer.from(JSON.stringify(payload), 'utf8');
        try {
            res.writeHead(status, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': String(body.length),
                'Cache-Control': 'no-store',
            });
            res.end(body);
        } catch {
            /* socket already gone */
        }
    }

    function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
        return new Promise((resolve) => {
            const chunks: Buffer[] = [];
            let size = 0;
            let settled = false;
            const finish = (value: Record<string, unknown> | undefined): void => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            req.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > MAX_BODY_BYTES) {
                    finish(undefined);
                    req.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            req.on('error', () => finish(undefined));
            req.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                if (text.trim() === '') return finish({});
                try {
                    const parsed: unknown = JSON.parse(text);
                    finish(parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined);
                } catch {
                    finish(undefined);
                }
            });
        });
    }

    /** Page-facing endpoints accept only same-origin (or origin-less) requests. */
    function sameOrigin(req: IncomingMessage): boolean {
        const origin = req.headers.origin;
        if (origin === undefined || origin === '') return true;
        try {
            return new URL(origin).host === req.headers.host;
        } catch {
            return false;
        }
    }

    /** Extension-facing endpoints: bearer token and never a browser Origin. */
    function fromExtension(req: IncomingMessage): boolean {
        if (req.headers.origin !== undefined) return false;
        const presented = req.headers[TOKEN_HEADER];
        if (typeof presented !== 'string' || presented.length !== token.length) return false;
        try {
            return crypto.timingSafeEqual(Buffer.from(presented, 'utf8'), Buffer.from(token, 'utf8'));
        } catch {
            return false;
        }
    }

    function queryOf(req: IncomingMessage): URLSearchParams {
        return new URL(req.url ?? '/', 'http://localhost').searchParams;
    }

    function textOf(value: unknown, max: number): string {
        return typeof value === 'string' ? value.slice(0, max) : '';
    }

    function asEdition(value: unknown): DshEdition | undefined {
        return value === 'desktop' || value === 'web' || value === 'cli' || value === 'unknown' ? value : undefined;
    }

    // -------------------------------------------------------- registry -------

    function liveConnections(): Connection[] {
        const list: Connection[] = [];
        for (const conn of connections.values()) {
            if (!conn.closed) list.push(conn);
        }
        return list;
    }

    function targetSummary(conn: Connection): DshTarget {
        return {
            tabId: conn.tabId,
            label: conn.label,
            writable: conn.writable,
            sessionId: conn.sessionId,
            edition: conn.edition,
            client: conn.client,
            stage: conn.stage,
            note: conn.note,
            focused: conn.focused,
            connectedAt: conn.connectedAt,
            lastFocusAt: conn.lastFocusAt,
        };
    }

    function identity(): Identity {
        return {
            bridge: 'dsh-add-to-terminal',
            schema: SCHEMA,
            instanceId,
            edition,
            ...(profile === undefined ? {} : { profile }),
            ...(config?.label === undefined || config.label === '' ? {} : { label: config.label }),
            pid: process.pid,
            pluginVersion: PLUGIN_VERSION,
            route: ROUTE,
            time: Date.now(),
        };
    }

    function handlePing(req: IncomingMessage, res: ServerResponse): void {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        sendJson(res, 200, { ok: true, ...identity() });
    }

    function handleStream(req: IncomingMessage, res: ServerResponse): void {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: 'cross-origin' });
        const tabId = textOf(queryOf(req).get('tabId'), 64);
        if (tabId === '') return sendJson(res, 400, { ok: false, error: 'tabId-required' });

        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        if (typeof req.socket?.setTimeout === 'function') req.socket.setTimeout(0);

        // A reload reconnects with the same tabId; retire the stale socket.
        const previous = connections.get(tabId);
        if (previous !== undefined && previous.res !== res) {
            previous.closed = true;
            connections.delete(tabId);
            try {
                previous.res.end();
            } catch {
                /* already closed */
            }
        }

        const conn: Connection = {
            tabId,
            res,
            label: 'DSH 页面',
            writable: false,
            sessionId: null,
            edition,
            client: null,
            stage: null,
            note: null,
            focused: false,
            connectedAt: Date.now(),
            lastFocusAt: 0,
            closed: false,
        };
        connections.set(tabId, conn);

        const cleanup = (): void => {
            if (conn.closed) return;
            conn.closed = true;
            if (connections.get(tabId) === conn) connections.delete(tabId);
            try {
                res.end();
            } catch {
                /* already closed */
            }
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);

        // A page reaching us is proof the bridge is reachable: make sure the
        // extension can find it too.
        ensureDiscovery();

        try {
            res.write(`event: hello\ndata: ${JSON.stringify({ tabId, route: ROUTE, instanceId, edition })}\n\n`);
        } catch {
            cleanup();
        }
        return undefined;
    }

    async function handlePresent(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: 'cross-origin' });
        const body = await readJsonBody(req);
        if (body === undefined) return sendJson(res, 400, { ok: false, error: 'bad-body' });
        const tabId = textOf(body.tabId, 64);
        const conn = connections.get(tabId);
        if (conn === undefined || conn.closed) return sendJson(res, 404, { ok: false, error: 'unknown-tab' });
        if (typeof body.label === 'string' && body.label.trim() !== '') conn.label = body.label.trim().slice(0, 160);
        if (typeof body.writable === 'boolean') conn.writable = body.writable;
        if (body.sessionId === null || typeof body.sessionId === 'string') conn.sessionId = body.sessionId;
        const reportedEdition = asEdition(body.edition);
        if (reportedEdition !== undefined) conn.edition = reportedEdition;
        if (typeof body.client === 'string') conn.client = body.client.slice(0, 40);
        if (typeof body.stage === 'string') conn.stage = body.stage.slice(0, 40);
        if (typeof body.note === 'string') conn.note = body.note.slice(0, 280);
        else if (body.note === null) conn.note = null;
        if (typeof body.focused === 'boolean') {
            conn.focused = body.focused;
            if (body.focused) conn.lastFocusAt = Date.now();
        }
        return sendJson(res, 200, { ok: true });
    }

    function handleTargets(req: IncomingMessage, res: ServerResponse): void {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!fromExtension(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return sendJson(res, 200, {
            ok: true,
            route: ROUTE,
            bridge: { instanceId, edition, ...(profile === undefined ? {} : { profile }), pluginVersion: PLUGIN_VERSION },
            targets: liveConnections().map(targetSummary),
            now: Date.now(),
        });
    }

    async function handleContext(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!fromExtension(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        const tabId = textOf(queryOf(req).get('tabId'), 64);
        const conn = connections.get(tabId);
        if (conn === undefined || conn.closed) return sendJson(res, 404, { ok: false, error: 'not-connected' });
        let cwd: string | null = null;
        const sessionQuery = sessionQueryService();
        if (conn.sessionId !== null && sessionQuery !== undefined) {
            try {
                const records = await sessionQuery.filterSessions([{ kind: 'id', values: [conn.sessionId] }]);
                const header = records[0]?.header;
                if (header !== undefined && typeof header.cwd === 'string') cwd = header.cwd;
            } catch {
                cwd = null;
            }
        }
        return sendJson(res, 200, { ok: true, tabId: conn.tabId, sessionId: conn.sessionId, cwd });
    }

    /**
     * Pick the page a push goes to. An exact tabId wins; otherwise a lone page
     * is used, and with several candidates the most recently focused writable one.
     */
    function chooseTarget(tabId: string): { conn: Connection } | { error: string } {
        const list = liveConnections();
        if (tabId !== '' && tabId !== 'auto') {
            const conn = connections.get(tabId);
            if (conn === undefined || conn.closed) return { error: 'not-connected' };
            return { conn };
        }
        const writable = list.filter((conn) => conn.writable);
        if (writable.length === 1) return { conn: writable[0] };
        if (writable.length > 1) {
            const sorted = writable
                .slice()
                .sort((a, b) => (b.lastFocusAt - a.lastFocusAt) || (b.connectedAt - a.connectedAt));
            return { conn: sorted[0] };
        }
        if (list.length === 1) return { conn: list[0] };
        if (list.length === 0) return { error: 'no-page' };
        return { error: 'no-writable-page' };
    }

    function pushToPage(conn: Connection, nonce: string, text: string): Promise<Record<string, unknown>> {
        return new Promise((resolve) => {
            let timer: NodeJS.Timeout | null = null;
            let settled = false;
            const finish = (payload: Record<string, unknown>): void => {
                if (settled) return;
                settled = true;
                pendingAcks.delete(nonce);
                if (timer !== null) clearTimeout(timer);
                resolve(payload);
            };
            timer = setTimeout(() => finish({ ok: false, delivered: false, reason: 'no-ack' }), ACK_TIMEOUT_MS);
            pendingAcks.set(nonce, { finish, tabId: conn.tabId });
            try {
                const item: BridgeItem & { ts: number } = { nonce, text, ts: Date.now() };
                conn.res.write(`event: item\ndata: ${JSON.stringify(item)}\n\n`);
            } catch {
                finish({ ok: false, delivered: false, reason: 'not-connected' });
            }
        });
    }

    async function handlePush(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!fromExtension(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        const body = await readJsonBody(req);
        if (body === undefined) return sendJson(res, 400, { ok: false, error: 'bad-body' });
        // The extension routes a target to the bridge that reported it; a
        // mismatched instance means its target list is stale.
        const requestedInstance = textOf(body.instanceId, 64);
        if (requestedInstance !== '' && requestedInstance !== instanceId) {
            return sendJson(res, 200, {
                ok: false,
                delivered: false,
                reason: 'wrong-instance',
                instanceId,
                targets: liveConnections().map(targetSummary),
            });
        }
        const text = typeof body.text === 'string' ? body.text : '';
        if (text.trim() === '') return sendJson(res, 400, { ok: false, error: 'empty-text' });
        if (text.length > MAX_TEXT_CHARS) return sendJson(res, 413, { ok: false, error: 'text-too-long' });
        const nonce = typeof body.nonce === 'string' && body.nonce !== '' ? body.nonce.slice(0, 80) : crypto.randomUUID();
        const requested = typeof body.tabId === 'string' ? body.tabId.slice(0, 64) : 'auto';

        const chosen = chooseTarget(requested);
        if ('error' in chosen) {
            return sendJson(res, 200, { ok: false, delivered: false, reason: chosen.error, targets: liveConnections().map(targetSummary) });
        }
        const conn = chosen.conn;
        if (!conn.writable) {
            return sendJson(res, 200, { ok: false, delivered: false, reason: 'not-writable', tabId: conn.tabId, label: conn.label });
        }
        const outcome = await pushToPage(conn, nonce, text);
        return sendJson(res, 200, { ...outcome, tabId: conn.tabId, label: conn.label, sessionId: conn.sessionId, instanceId });
    }

    async function handleAck(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
        if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: 'cross-origin' });
        const body = await readJsonBody(req);
        if (body === undefined) return sendJson(res, 400, { ok: false, error: 'bad-body' });
        const nonce = typeof body.nonce === 'string' ? body.nonce : '';
        const entry = pendingAcks.get(nonce);
        if (entry !== undefined) {
            const ok = body.ok !== false;
            entry.finish({
                ok,
                delivered: ok,
                reason: ok ? undefined : (typeof body.reason === 'string' ? body.reason : 'insert-failed'),
            });
        }
        return sendJson(res, 200, { ok: true });
    }

    function route(
        handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
    ): (req: IncomingMessage, res: ServerResponse) => void {
        return (req, res) => {
            void Promise.resolve()
                .then(() => handler(req, res))
                .catch((error: unknown) => {
                    const message = error instanceof Error ? error.message : String(error);
                    if (!res.headersSent) sendJson(res, 400, { ok: false, error: message });
                    else {
                        try {
                            res.end();
                        } catch {
                            /* socket gone */
                        }
                    }
                });
        };
    }

    // ------------------------------------------------------ discovery -------

    function discoveryPayload(): Record<string, unknown> {
        const port = Number(webServer.port ?? 0);
        const host = webServer.host === '0.0.0.0' ? '127.0.0.1' : (webServer.host ?? '127.0.0.1');
        return {
            schema: SCHEMA,
            instanceId,
            edition,
            ...(profile === undefined ? {} : { profile }),
            ...(config?.label === undefined || config.label === '' ? {} : { label: config.label }),
            url: `http://${host}:${port}`,
            port,
            host,
            token,
            route: ROUTE,
            pid: process.pid,
            startedAt,
            updatedAt: Date.now(),
            pluginVersion: PLUGIN_VERSION,
        };
    }

    /** Write JSON through a private temp file so a reader never sees a half-written bridge. */
    function writeJsonAtomic(file: string, payload: unknown): void {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
        try {
            fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(temp, file);
            try {
                fs.chmodSync(file, 0o600);
            } catch {
                /* best effort (Windows) */
            }
        } catch (error) {
            try {
                fs.rmSync(temp, { force: true });
            } catch {
                /* best effort */
            }
            throw error;
        }
    }

    /** Who owns the legacy discovery file right now, if anyone. */
    function legacyOwner(): string | undefined {
        try {
            const parsed = JSON.parse(fs.readFileSync(legacyFile, 'utf8')) as { token?: unknown };
            return typeof parsed.token === 'string' ? parsed.token : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Publish this instance. The per-instance file is always ours; the legacy
     * file is written only when nobody else owns it, so a live reload can have
     * two instances briefly alive without the older one stealing the rendezvous
     * older extension versions rely on.
     */
    function writeDiscovery(attempt = 0): void {
        if (stopped) return;
        const port = Number(webServer.port ?? 0);
        if (!Number.isFinite(port) || port === 0) {
            if (attempt < 40) discoveryRetry = setTimeout(() => writeDiscovery(attempt + 1), 250);
            return;
        }
        const payload = discoveryPayload();
        try {
            writeJsonAtomic(instanceFile, payload);
            if (legacyOwner() === undefined || legacyOwner() === token) writeJsonAtomic(legacyFile, payload);
            if (!published) {
                published = true;
                const where = profile === undefined ? edition : `${edition}/${profile}`;
                console.log(`[dsh-add-to-terminal] bridge ready at ${String(payload.url)}${ROUTE} (${where}, discovery: ${instanceFile})`);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`[dsh-add-to-terminal] could not publish discovery in ${discoveryRoot}: ${message}`);
        }
    }

    /**
     * Republish when a file is missing or unreadable. Also the 30 s self-heal:
     * a temp cleanup (or a lost race) must not disable the bridge for good.
     */
    function ensureDiscovery(): void {
        if (stopped) return;
        writeDiscovery();
    }

    /** Remove a stale instance file left behind by a crashed host. */
    function pruneInstances(): void {
        try {
            for (const entry of fs.readdirSync(instancesDir)) {
                if (!entry.endsWith('.json')) continue;
                const file = path.join(instancesDir, entry);
                if (file === instanceFile) continue;
                try {
                    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid?: unknown; updatedAt?: unknown };
                    const pid = Number(parsed.pid);
                    const updatedAt = Number(parsed.updatedAt);
                    if (isPidAlive(pid)) continue;
                    if (Number.isFinite(updatedAt) && Date.now() - updatedAt < STALE_INSTANCE_MS) continue;
                    fs.rmSync(file, { force: true });
                } catch {
                    /* unreadable: leave it for the extension to ignore */
                }
            }
        } catch {
            /* no directory yet */
        }
    }

    function removeDiscovery(): void {
        // Same rule on the way out: a newer instance's legacy file stays.
        try {
            fs.rmSync(instanceFile, { force: true });
        } catch {
            /* best effort */
        }
        if (legacyOwner() !== token) return;
        try {
            fs.rmSync(legacyFile, { force: true });
        } catch {
            /* best effort */
        }
    }

    const routeDisposers = [
        webServer.register({ kind: 'exact', path: `${ROUTE}/ping`, handler: route(handlePing) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/stream`, handler: route(handleStream) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/present`, handler: route(handlePresent) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/targets`, handler: route(handleTargets) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/context`, handler: route(handleContext) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/push`, handler: route(handlePush) }),
        webServer.register({ kind: 'exact', path: `${ROUTE}/ack`, handler: route(handleAck) }),
    ];

    pingTimer = setInterval(() => {
        for (const conn of liveConnections()) {
            try {
                conn.res.write(': ping\n\n');
            } catch {
                conn.closed = true;
                connections.delete(conn.tabId);
                try {
                    conn.res.end();
                } catch {
                    /* socket gone */
                }
            }
        }
    }, SSE_PING_MS);
    if (typeof pingTimer.unref === 'function') pingTimer.unref();

    discoveryTimer = setInterval(() => {
        ensureDiscovery();
    }, 30_000);
    if (typeof discoveryTimer.unref === 'function') discoveryTimer.unref();

    pruneInstances();
    writeDiscovery();

    ctx.effect(() => () => {
        stopped = true;
        if (pingTimer !== null) clearInterval(pingTimer);
        if (discoveryTimer !== null) clearInterval(discoveryTimer);
        if (discoveryRetry !== null) clearTimeout(discoveryRetry);
        for (const entry of pendingAcks.values()) entry.finish({ ok: false, delivered: false, reason: 'disposed' });
        pendingAcks.clear();
        for (const conn of connections.values()) {
            conn.closed = true;
            try {
                conn.res.end();
            } catch {
                /* socket gone */
            }
        }
        connections.clear();
        for (const dispose of routeDisposers) {
            try {
                dispose();
            } catch {
                /* already removed */
            }
        }
        removeDiscovery();
    }, 'dsh-add-to-terminal: bridge routes');
}
