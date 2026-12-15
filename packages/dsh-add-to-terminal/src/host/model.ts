import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DshEdition } from '@add-to-terminal/protocol';

export interface BridgeConfig {
    /** Force the surface instead of detecting it. */
    edition?: DshEdition;
    /** Override the OS temp discovery root (tests and special deployments). */
    discoveryRoot?: string;
    /** Optional human label surfaced by /info and the discovery file. */
    label?: string;
}

export interface CordisContext {
    get(name: string): unknown;
    effect(callback: () => () => void, label?: string): unknown;
}

export type WebAuthPolicy = 'anonymous' | 'required' | 'deny';

export interface WebRoute {
    kind: 'exact' | 'prefix';
    path: string;
    /** DSH 0.3 requires an explicit policy; omitted routes default to required. */
    auth?: WebAuthPolicy;
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
}

export interface WebServerLike {
    readonly port?: number;
    readonly host?: string;
    readonly protocol?: 'http:' | 'https:';
    register(route: WebRoute): () => void;
}

export interface SessionQueryLike {
    filterSessions(
        filters: readonly unknown[],
        signal?: AbortSignal,
    ): Promise<ReadonlyArray<{ header?: { cwd?: string } }>>;
}

/** One DSH page (a browser tab or the DSH Desktop window) holding an SSE stream. */
export interface Connection {
    tabId: string;
    res: ServerResponse;
    label: string;
    writable: boolean;
    sessionId: string | null;
    edition: DshEdition;
    client: string | null;
    stage: string | null;
    note: string | null;
    focused: boolean;
    connectedAt: number;
    lastFocusAt: number;
    /** Last accepted page-side present revision for this connection. */
    presentRevision: number;
    closed: boolean;
}
