import type { DshDeliveryPreferencePort } from '../ports/preference';

/** New global key; the old workspace-scoped disconnect key is deliberately not read. */
export const DSH_PAUSED_KEY = 'addToTerminal.dshPaused';

/** The small part of VS Code's Memento this class needs. */
export interface PreferenceStore {
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): PromiseLike<void>;
}

/**
 * Persists the global DSH delivery switch in VS Code's globalState. The
 * in-memory value changes immediately so the next delivery sees the user's
 * choice even while the asynchronous write is still in flight.
 */
export class DshDeliveryPreference implements DshDeliveryPreferencePort {
    private paused: boolean;
    private readonly listeners = new Set<(paused: boolean) => void>();
    private writeChain: Promise<void> = Promise.resolve();

    constructor(private readonly storage: PreferenceStore) {
        this.paused = storage.get<boolean>(DSH_PAUSED_KEY, false) === true;
    }

    isPaused(): boolean {
        return this.paused;
    }

    async setPaused(paused: boolean): Promise<void> {
        if (this.paused === paused) return;
        const previous = this.paused;
        this.paused = paused;
        this.emit();

        // Serialize writes so rapid toggles persist in the order the user clicked.
        const write = this.writeChain.then(() => this.storage.update(DSH_PAUSED_KEY, paused));
        this.writeChain = write.then(() => undefined, () => undefined);
        try {
            await write;
        } catch (error) {
            // Only roll back if no newer toggle has already superseded this one.
            if (this.paused === paused) {
                this.paused = previous;
                this.emit();
            }
            throw error;
        }
    }

    async toggle(): Promise<boolean> {
        const next = !this.paused;
        await this.setPaused(next);
        return next;
    }

    onDidChange(listener: (paused: boolean) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    dispose(): void {
        this.listeners.clear();
    }

    private emit(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(this.paused);
            } catch (error) {
                console.warn('[add-to-terminal] DSH preference listener failed:', error);
            }
        }
    }
}
