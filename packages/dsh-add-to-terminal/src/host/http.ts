import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
    API_ROUTES,
    BRIDGE_ROUTE,
    MAX_BODY_BYTES,
    MAX_TAB_ID_CHARS,
    MAX_TEXT_CHARS,
    parseAckRequest,
    parsePresentRequest,
    parsePushRequest,
    PROTOCOL_VERSION,
    TOKEN_HEADER,
    type InfoResponse,
} from '@add-to-terminal/protocol';
import type { DeliveryService } from './deliveryService';
import type { WebRoute } from './model';
import type { PageRegistry } from './pageRegistry';

export interface RouteDependencies {
    identity(): InfoResponse;
    token: string;
    registry: PageRegistry;
    delivery: DeliveryService;
    ensureDiscovery(): void;
}

type BodyResult =
    | { ok: true; body: unknown }
    | { ok: false; status: 400 | 413; error: string };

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
        // Socket already gone.
    }
}

function sendError(res: ServerResponse, status: number, error: string, instanceId?: string): void {
    sendJson(res, status, {
        ok: false,
        protocol: PROTOCOL_VERSION,
        error,
        ...(instanceId === undefined ? {} : { instanceId }),
    });
}

function methodIs(req: IncomingMessage, method: string): boolean {
    return req.method === method;
}

function readJsonBody(req: IncomingMessage): Promise<BodyResult> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        let settled = false;
        const finish = (result: BodyResult): void => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        req.on('data', (chunk: Buffer) => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                tooLarge = true;
                chunks.length = 0;
                return;
            }
            chunks.push(chunk);
        });
        req.on('error', () => finish({ ok: false, status: 400, error: 'bad-body' }));
        req.on('end', () => {
            if (tooLarge) {
                finish({ ok: false, status: 413, error: 'body-too-large' });
                return;
            }
            const text = Buffer.concat(chunks).toString('utf8');
            if (text.trim() === '') {
                finish({ ok: true, body: {} });
                return;
            }
            try {
                const parsed: unknown = JSON.parse(text);
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    finish({ ok: false, status: 400, error: 'bad-body' });
                    return;
                }
                finish({ ok: true, body: parsed });
            } catch {
                finish({ ok: false, status: 400, error: 'bad-body' });
            }
        });
    });
}

function sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined || origin === '') return true;
    try {
        return new URL(origin).host === req.headers.host;
    } catch {
        return false;
    }
}

function fromExtension(req: IncomingMessage, token: string): boolean {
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

function route(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
    return (req: IncomingMessage, res: ServerResponse): void => {
        void Promise.resolve()
            .then(() => handler(req, res))
            .catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                if (!res.headersSent) sendJson(res, 400, { ok: false, protocol: PROTOCOL_VERSION, error: message });
                else {
                    try { res.end(); } catch { /* socket gone */ }
                }
            });
    };
}

export function createRoutes(deps: RouteDependencies): WebRoute[] {
    const instanceId = (): string => deps.identity().instanceId;

    const handleInfo: WebRoute['handler'] = (req, res) => {
        if (!methodIs(req, 'GET')) return sendError(res, 405, 'method-not-allowed');
        if (!sameOrigin(req)) return sendError(res, 403, 'cross-origin');
        sendJson(res, 200, deps.identity());
    };

    const handleStatus: WebRoute['handler'] = (req, res) => {
        if (!methodIs(req, 'GET')) return sendError(res, 405, 'method-not-allowed');
        if (!fromExtension(req, deps.token)) return sendError(res, 401, 'unauthorized', instanceId());
        sendJson(res, 200, deps.delivery.status());
    };

    const handleContext: WebRoute['handler'] = async (req, res) => {
        if (!methodIs(req, 'GET')) return sendError(res, 405, 'method-not-allowed');
        if (!fromExtension(req, deps.token)) return sendError(res, 401, 'unauthorized', instanceId());
        sendJson(res, 200, await deps.delivery.context());
    };

    const handlePush: WebRoute['handler'] = async (req, res) => {
        if (!methodIs(req, 'POST')) return sendError(res, 405, 'method-not-allowed');
        if (!fromExtension(req, deps.token)) return sendError(res, 401, 'unauthorized', instanceId());
        const body = await readJsonBody(req);
        if (!body.ok) return sendError(res, body.status, body.error, instanceId());
        const request = parsePushRequest(body.body);
        if (request === undefined) return sendError(res, 400, 'bad-request', instanceId());
        if (request.text.trim() === '') return sendError(res, 400, 'empty-text', instanceId());
        if (request.text.length > MAX_TEXT_CHARS) return sendError(res, 413, 'text-too-long', instanceId());
        sendJson(res, 200, await deps.delivery.push(request));
    };

    const handleStream: WebRoute['handler'] = (req, res) => {
        if (!methodIs(req, 'GET')) return sendError(res, 405, 'method-not-allowed');
        if (!sameOrigin(req)) return sendError(res, 403, 'cross-origin');
        const tabId = (queryOf(req).get('tabId') ?? '').slice(0, MAX_TAB_ID_CHARS);
        if (tabId === '') return sendError(res, 400, 'tabId-required', instanceId());

        try {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
                'X-Accel-Buffering': 'no',
            });
            if (typeof res.flushHeaders === 'function') res.flushHeaders();
            if (typeof req.socket?.setTimeout === 'function') req.socket.setTimeout(0);
        } catch {
            try { res.end(); } catch { /* socket gone */ }
            return;
        }

        const conn = deps.registry.connect(tabId, req, res);
        deps.ensureDiscovery();
        try {
            res.write(`event: hello\ndata: ${JSON.stringify({
                tabId,
                route: BRIDGE_ROUTE,
                instanceId: instanceId(),
                edition: conn.edition,
                protocol: PROTOCOL_VERSION,
            })}\n\n`);
        } catch {
            deps.registry.drop(conn);
        }
    };

    const handlePresent: WebRoute['handler'] = async (req, res) => {
        if (!methodIs(req, 'POST')) return sendError(res, 405, 'method-not-allowed');
        if (!sameOrigin(req)) return sendError(res, 403, 'cross-origin');
        const body = await readJsonBody(req);
        if (!body.ok) return sendError(res, body.status, body.error, instanceId());
        const request = parsePresentRequest(body.body);
        if (request === undefined) return sendError(res, 400, 'bad-request', instanceId());
        if (deps.registry.present(request) === undefined) return sendError(res, 404, 'unknown-tab', instanceId());
        sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
    };

    const handleAck: WebRoute['handler'] = async (req, res) => {
        if (!methodIs(req, 'POST')) return sendError(res, 405, 'method-not-allowed');
        if (!sameOrigin(req)) return sendError(res, 403, 'cross-origin');
        const body = await readJsonBody(req);
        if (!body.ok) return sendError(res, body.status, body.error, instanceId());
        const request = parseAckRequest(body.body);
        if (request === undefined) return sendError(res, 400, 'bad-request', instanceId());
        deps.delivery.ack(request);
        sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
    };

    return [
        { kind: 'exact', path: API_ROUTES.info, auth: 'anonymous', handler: route(handleInfo) },
        { kind: 'exact', path: API_ROUTES.status, auth: 'anonymous', handler: route(handleStatus) },
        { kind: 'exact', path: API_ROUTES.context, auth: 'anonymous', handler: route(handleContext) },
        { kind: 'exact', path: API_ROUTES.push, auth: 'anonymous', handler: route(handlePush) },
        { kind: 'exact', path: API_ROUTES.stream, auth: 'required', handler: route(handleStream) },
        { kind: 'exact', path: API_ROUTES.present, auth: 'required', handler: route(handlePresent) },
        { kind: 'exact', path: API_ROUTES.ack, auth: 'required', handler: route(handleAck) },
    ];
}
