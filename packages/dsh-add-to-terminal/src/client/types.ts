export interface InputActionsLike {
    captureInsertion(): unknown;
    insertText(text: string, span: unknown): boolean;
}

export interface InputStateLike {
    draft?: string;
}

export interface SessionMetaLike {
    cwd?: string;
    title?: string;
    displayTitle?: string;
}

export interface SessionsSnapshotLike {
    byId?: Record<string, SessionMetaLike | undefined>;
}

export interface SeatProps {
    sessionId?: string | null;
    inputActions?: InputActionsLike;
    useInput?: <S>(selector: (state: InputStateLike) => S) => S;
    useSessions?: <S>(selector: (state: SessionsSnapshotLike) => S) => S;
}

export interface ReactLike {
    createElement(type: unknown, props: unknown): unknown;
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
}

export interface ClientContext {
    slots?: {
        inject(key: string, callback: () => unknown): unknown;
        register(options: Record<string, unknown>, component: unknown): () => void;
    };
    effect?(execute: () => void | (() => void), label?: string): unknown;
}

export interface ClientModule {
    name: string;
    inject: string[];
    apply(ctx: ClientContext): () => void;
}

export interface ModuleLoaderLike {
    load(definition: {
        id: string;
        factory: (require: (name: string) => unknown) => unknown;
    }): void;
}
