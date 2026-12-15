import { labelForSession, labelForTitle } from './labels';
import type { BridgePageClient } from './connection';
import type { ReactLike, SeatProps, InputStateLike, SessionsSnapshotLike } from './types';

function fallbackInput<S>(selector: (state: InputStateLike) => S): S {
    return selector({});
}

function fallbackSessions<S>(selector: (state: SessionsSnapshotLike) => S): S {
    return selector({ byId: {} });
}

/** A pure binding component: it reports composer state and owns no connection. */
export function createBridgeSeat(React: ReactLike, client: BridgePageClient): (props: SeatProps) => null {
    function BridgeSeat(props: SeatProps): null {
        const selectDraft = typeof props.useInput === 'function' ? props.useInput : fallbackInput;
        let draft = '';
        try {
            draft = selectDraft((state) => (state === null || state === undefined ? '' : String(state.draft ?? '')));
        } catch (error) {
            client.note('useInput', error);
        }

        const sessionId = props.sessionId ?? null;
        const selectSessions = typeof props.useSessions === 'function' ? props.useSessions : fallbackSessions;
        let sessionLabel: string | undefined;
        try {
            const meta = selectSessions((state) =>
                (state === null || state === undefined ? null : state.byId?.[sessionId ?? ''] ?? null));
            sessionLabel = labelForSession(meta);
        } catch (error) {
            client.note('useSessions', error);
        }

        React.useEffect(() => {
            try {
                client.setDraft(draft);
            } catch (error) {
                client.note('draft effect', error);
            }
        }, [draft]);

        React.useEffect(() => {
            try {
                client.setLabel(sessionLabel ?? labelForTitle(document));
            } catch (error) {
                client.note('label effect', error);
            }
        }, [sessionLabel]);

        React.useEffect(() => {
            let release: (() => void) | undefined;
            try {
                release = client.bindComposer(sessionId, props.inputActions);
            } catch (error) {
                client.note('bind effect', error);
            }
            return () => {
                try {
                    release?.();
                } catch (error) {
                    client.note('unbind effect', error);
                }
            };
        }, [sessionId, props.inputActions]);

        return null;
    }

    return BridgeSeat;
}
