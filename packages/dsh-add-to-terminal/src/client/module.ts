import { BridgePageClient } from './connection';
import { createBridgeSeat } from './seat';
import type { ClientContext, ClientModule, ReactLike } from './types';

const SLOT_KEY = 'conversation.input.left';
const SLOT_ID = 'dsh-add-to-terminal';
const SLOT_ORDER = 95;

export function createClientModule(React: ReactLike): ClientModule {
    function apply(ctx: ClientContext): () => void {
        const slots = ctx.slots;
        if (slots === undefined) {
            // A non-UI realm (or a script-isolated duplicate) has nowhere to
            // bind a composer. Starting a second SSE client there would only
            // report writable=false and compete for the bridge target.
            return () => {};
        }

        let client: BridgePageClient | undefined;
        let disposeSeat: (() => void) | undefined;

        const start = (): (() => void) => {
            let page: BridgePageClient | undefined;
            try {
                page = new BridgePageClient();
                client = page;
                page.start();
                const active = page;
                const seat = createBridgeSeat(React, active);
                const injected = slots.inject(SLOT_KEY, () => {
                    if (client !== active) return () => {};
                    active.setStage('slot-registered');
                    return slots.register(
                        { name: SLOT_KEY, id: SLOT_ID, order: SLOT_ORDER },
                        seat,
                    );
                });
                disposeSeat = typeof injected === 'function' ? injected as () => void : undefined;
                if (active.currentStage === 'loaded') active.setStage('applied');
            } catch (error) {
                page?.note('apply', error);
                try { page?.dispose(); } catch { /* already disposed */ }
                if (client === page) client = undefined;
                page = undefined;
            }

            return () => {
                try { disposeSeat?.(); } catch { /* already disposed */ }
                disposeSeat = undefined;
                try { page?.dispose(); } catch { /* already disposed */ }
                if (client === page) client = undefined;
            };
        };

        // Cordis owns effect cleanup across HMR and plugin replacement. Fall
        // back to the apply-return disposer for older client runtimes.
        if (typeof ctx.effect === 'function') {
            ctx.effect(start, 'dsh-add-to-terminal: page bridge');
            return () => {};
        }
        return start();
    }

    return {
        name: SLOT_ID,
        inject: ['slots'],
        apply,
    };
}
