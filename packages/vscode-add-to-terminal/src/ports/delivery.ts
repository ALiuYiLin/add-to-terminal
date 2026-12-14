import type { DshEdition, PageTarget } from '@add-to-terminal/protocol';

/** Outcome of one transport attempt. */
export interface SinkResult {
    ok: boolean;
    detail: string;
    /**
     * The push may have reached the page, but no confirmation was received.
     * Callers must not silently fall back to another destination: that could
     * insert the same reference twice.
     */
    uncertain?: boolean;
    /**
     * DSH is simply not in play: no bridge, no connected page. This is a
     * terminal-only user's normal state, so callers may fall back quietly.
     */
    unavailable?: boolean;
}

export interface TextSink {
    send(text: string): Promise<SinkResult>;
}

export interface DshDeliveryPort {
    deliver(render: (cwd: string | undefined) => string): Promise<SinkResult>;
}

export type DshStatusKind = 'ready' | 'no-target' | 'unavailable' | 'problem';

export interface DshStatus {
    kind: DshStatusKind;
    edition?: DshEdition;
    target?: PageTarget;
    pageCount?: number;
    detail?: string;
}

export interface DshStatusPort {
    status(): Promise<DshStatus>;
}
