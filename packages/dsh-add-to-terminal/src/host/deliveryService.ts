import {
    ACK_TIMEOUT_MS,
    isBridgeReason,
    PROTOCOL_VERSION,
    type AckRequest,
    type BridgeReason,
    type ContextResponse,
    type PushRequest,
    type PushResponse,
    type StatusResponse,
} from '@add-to-terminal/protocol';
import type { Connection, SessionQueryLike } from './model';
import type { PageRegistry } from './pageRegistry';

interface PushOutcome {
    ok: boolean;
    delivered: boolean;
    reason?: BridgeReason;
}

interface PendingAck {
    finish(outcome: PushOutcome): void;
    tabId: string;
}

/** Application service behind the HTTP API: status, context lookup and push/ack. */
export class DeliveryService {
    private readonly pendingAcks = new Map<string, PendingAck>();

    constructor(
        private readonly registry: PageRegistry,
        private readonly instanceId: string,
        private readonly sessionQuery: () => SessionQueryLike | undefined,
    ) {}

    status(): StatusResponse {
        const active = this.registry.activeWritable();
        return {
            ok: true,
            protocol: PROTOCOL_VERSION,
            instanceId: this.instanceId,
            target: active === undefined ? null : this.registry.summary(active),
            pageCount: this.registry.liveCount(),
        };
    }

    async context(): Promise<ContextResponse> {
        const chosen = this.registry.pickTarget();
        if ('error' in chosen) {
            return {
                ok: false,
                protocol: PROTOCOL_VERSION,
                instanceId: this.instanceId,
                reason: chosen.error,
            };
        }
        const conn = chosen.conn;
        let cwd: string | null = null;
        const query = this.sessionQuery();
        if (conn.sessionId !== null && query !== undefined) {
            try {
                const records = await query.filterSessions([{ kind: 'id', values: [conn.sessionId] }]);
                const header = records[0]?.header;
                if (header !== undefined && typeof header.cwd === 'string') cwd = header.cwd;
            } catch {
                cwd = null;
            }
        }
        return {
            ok: true,
            protocol: PROTOCOL_VERSION,
            instanceId: this.instanceId,
            target: this.registry.summary(conn),
            cwd,
        };
    }

    async push(request: PushRequest): Promise<PushResponse> {
        if (request.instanceId !== undefined && request.instanceId !== '' && request.instanceId !== this.instanceId) {
            return {
                ok: false,
                protocol: PROTOCOL_VERSION,
                delivered: false,
                reason: 'wrong-instance',
                instanceId: this.instanceId,
            };
        }

        const chosen = this.registry.pickTarget();
        if ('error' in chosen) {
            return {
                ok: false,
                protocol: PROTOCOL_VERSION,
                delivered: false,
                reason: chosen.error,
                instanceId: this.instanceId,
            };
        }
        const conn = chosen.conn;
        if (!conn.writable) {
            return {
                ok: false,
                protocol: PROTOCOL_VERSION,
                delivered: false,
                reason: 'not-writable',
                instanceId: this.instanceId,
                tabId: conn.tabId,
                label: conn.label,
            };
        }
        const outcome = await this.pushToPage(conn, request.nonce, request.text);
        if (outcome.ok) {
            return {
                ok: true,
                protocol: PROTOCOL_VERSION,
                delivered: true,
                nonce: request.nonce,
                instanceId: this.instanceId,
                tabId: conn.tabId,
                label: conn.label,
                sessionId: conn.sessionId,
            };
        }
        return {
            ok: false,
            protocol: PROTOCOL_VERSION,
            delivered: false,
            reason: outcome.reason ?? 'unknown',
            instanceId: this.instanceId,
            tabId: conn.tabId,
            label: conn.label,
        };
    }

    private pushToPage(conn: Connection, nonce: string, text: string): Promise<PushOutcome> {
        return new Promise((resolve) => {
            let timer: NodeJS.Timeout | undefined;
            let settled = false;
            const finish = (outcome: PushOutcome): void => {
                if (settled) return;
                settled = true;
                this.pendingAcks.delete(nonce);
                if (timer !== undefined) clearTimeout(timer);
                resolve(outcome);
            };
            timer = setTimeout(() => finish({ ok: false, delivered: false, reason: 'no-ack' }), ACK_TIMEOUT_MS);
            this.pendingAcks.set(nonce, { finish, tabId: conn.tabId });
            try {
                conn.res.write(`event: item\ndata: ${JSON.stringify({ nonce, text, ts: Date.now() })}\n\n`);
            } catch {
                finish({ ok: false, delivered: false, reason: 'no-page' });
            }
        });
    }

    ack(request: AckRequest): void {
        const pending = this.pendingAcks.get(request.nonce);
        if (pending === undefined) return;
        if (request.ok) {
            pending.finish({ ok: true, delivered: true });
            return;
        }
        const reason: BridgeReason = request.reason !== undefined && isBridgeReason(request.reason)
            ? request.reason
            : 'insert-failed';
        pending.finish({ ok: false, delivered: false, reason });
    }

    dispose(): void {
        for (const pending of this.pendingAcks.values()) {
            pending.finish({ ok: false, delivered: false, reason: 'disposed' });
        }
        this.pendingAcks.clear();
    }
}
