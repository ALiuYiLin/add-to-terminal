import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DshEdition, PageTarget, PresentRequest } from '@add-to-terminal/protocol';
import type { Connection } from './model';

export type TargetChoice = { conn: Connection } | { error: 'no-page' | 'no-writable-page' };

function sortByFocus(a: Connection, b: Connection): number {
    return (b.lastFocusAt - a.lastFocusAt) || (b.connectedAt - a.connectedAt);
}

/** Owns live page connections and the Host's single active-target decision. */
export class PageRegistry {
    private readonly connections = new Map<string, Connection>();

    constructor(private readonly hostEdition: DshEdition) {}

    /** Add a new stream; a reload with the same tabId retires the stale socket. */
    connect(tabId: string, req: IncomingMessage, res: ServerResponse, now = Date.now()): Connection {
        const previous = this.connections.get(tabId);
        if (previous !== undefined && previous.res !== res) {
            previous.closed = true;
            this.connections.delete(tabId);
            try { previous.res.end(); } catch { /* already closed */ }
        }

        const conn: Connection = {
            tabId,
            res,
            label: 'DSH 页面',
            writable: false,
            sessionId: null,
            edition: this.hostEdition,
            client: null,
            stage: null,
            note: null,
            focused: false,
            connectedAt: now,
            lastFocusAt: 0,
            presentRevision: 0,
            closed: false,
        };
        this.connections.set(tabId, conn);

        let cleaned = false;
        const cleanup = (): void => {
            if (cleaned) return;
            cleaned = true;
            conn.closed = true;
            if (this.connections.get(tabId) === conn) this.connections.delete(tabId);
            try { res.end(); } catch { /* already gone */ }
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        return conn;
    }

    drop(conn: Connection): void {
        conn.closed = true;
        if (this.connections.get(conn.tabId) === conn) this.connections.delete(conn.tabId);
        try { conn.res.end(); } catch { /* already gone */ }
    }

    liveConnections(): Connection[] {
        const result: Connection[] = [];
        for (const conn of this.connections.values()) {
            if (!conn.closed) result.push(conn);
        }
        return result;
    }

    liveCount(): number {
        return this.liveConnections().length;
    }

    find(tabId: string): Connection | undefined {
        const conn = this.connections.get(tabId);
        return conn === undefined || conn.closed ? undefined : conn;
    }

    /** Apply a page's self-reported state. */
    present(request: PresentRequest): Connection | undefined {
        const conn = this.find(request.tabId);
        if (conn === undefined) return undefined;
        if (request.revision !== undefined) {
            // A report generated before the machine slept can arrive after a
            // newer report. Only non-decreasing page revisions may change state.
            if (request.revision < conn.presentRevision) return conn;
            conn.presentRevision = request.revision;
        }
        if (request.label !== undefined) conn.label = request.label;
        if (request.writable !== undefined) conn.writable = request.writable;
        if (request.sessionId !== undefined) conn.sessionId = request.sessionId;
        if (request.edition !== undefined) conn.edition = request.edition;
        if (request.client !== undefined) conn.client = request.client;
        if (request.stage !== undefined) conn.stage = request.stage;
        if (request.note !== undefined) conn.note = request.note;
        if (request.focused !== undefined) {
            conn.focused = request.focused;
            if (request.focused) conn.lastFocusAt = Date.now();
        }
        return conn;
    }

    /** The only writable page, or the most recently focused one when several exist. */
    activeWritable(): Connection | undefined {
        const writable = this.liveConnections().filter((conn) => conn.writable);
        if (writable.length === 0) return undefined;
        writable.sort(sortByFocus);
        return writable[0];
    }

    pickTarget(): TargetChoice {
        const live = this.liveConnections();
        const writable = live.filter((conn) => conn.writable);
        if (writable.length === 0) {
            return { error: live.length === 0 ? 'no-page' : 'no-writable-page' };
        }
        writable.sort(sortByFocus);
        return { conn: writable[0] as Connection };
    }

    summary(conn: Connection): PageTarget {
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

    pingAll(write: (conn: Connection) => void): void {
        for (const conn of this.liveConnections()) {
            try {
                write(conn);
            } catch {
                this.drop(conn);
            }
        }
    }

    closeAll(): void {
        for (const conn of this.connections.values()) {
            conn.closed = true;
            try { conn.res.end(); } catch { /* already gone */ }
        }
        this.connections.clear();
    }
}
