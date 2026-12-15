import { BridgePageClient } from './connection';
import { createBridgeSeat } from './seat';
import type { ClientContext, ClientModule, ReactLike } from './types';

const SLOT_KEY = 'conversation.input.left';
const SLOT_ID = 'dsh-add-to-terminal';
const SLOT_ORDER = 95;

export function createClientModule(React: ReactLike): ClientModule {
    function apply(ctx: ClientContext): () => void {
        let client: BridgePageClient | undefined;
        let disposeSeat: (() => void) | undefined;

        try {
            client = new BridgePageClient();
            client.start();
            if (ctx.slots === undefined) {
                client.setStage('no-slots-service');
                client.note('apply', new Error('ctx.slots is unavailable'));
            } else {
                const slots = ctx.slots;
                const seat = createBridgeSeat(React, client);
                const injected = slots.inject(SLOT_KEY, () => {
                    const active = client as BridgePageClient;
                    active.setStage('slot-registered');
                    return slots.register(
                        { name: SLOT_KEY, id: SLOT_ID, order: SLOT_ORDER },
                        seat,
                    );
                });
                disposeSeat = typeof injected === 'function' ? injected as () => void : undefined;
            }
            if (client.currentStage === 'loaded') client.setStage('applied');
        } catch (error) {
            client?.note('apply', error);
        }

        return () => {
            try { disposeSeat?.(); } catch { /* already disposed */ }
            try { client?.dispose(); } catch { /* already disposed */ }
        };
    }

    return {
        name: SLOT_ID,
        inject: ['slots'],
        apply,
    };
}
