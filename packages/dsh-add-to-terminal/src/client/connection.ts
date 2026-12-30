import {
    API_ROUTES,
    isInfoResponse,
    isProtocolCompatible,
    parseStreamHello,
    parseStreamItem,
    type DshEdition,
    type StreamItem,
} from '@add-to-terminal/protocol';
import type { InputActionsLike } from './types';

const MAX_PROCESSED = 100;
const PROBE_MIN_MS = 3_000;
const PROBE_MAX_MS = 60_000;
const FLASH_MS = 6_000;
const PRESENT_INTERVAL_MS = 15_000;

export interface BridgePageClientOptions {
    window?: Window;
    document?: Document;
}

interface BoundComposer {
    sessionId: string | null;
    inputActions: InputActionsLike;
}

interface DeliveryResult {
    ok: boolean;
    reason?: 'no-composer' | 'insert-failed';
}

/** One page-side service instance: connection, reports and idempotent draft writes. */
export class BridgePageClient {
    private readonly tabId: string;
    private readonly edition: DshEdition;
    private readonly processed = new Map<string, DeliveryResult>();
    private readonly windowRef: Window;
    private readonly documentRef: Document;
    private es: EventSource | null = null;
    private bound: BoundComposer | null = null;
    private draft = '';
    private label: string;
    private stageValue = 'loaded';
    private noteValue: string | null = null;
    private titleObserver: MutationObserver | null = null;
    private flashTimer: ReturnType<typeof setTimeout> | undefined;
    private probeTimer: ReturnType<typeof setTimeout> | undefined;
    private presentTimer: ReturnType<typeof setInterval> | undefined;
    private backoffMs = PROBE_MIN_MS;
    private bindingVersion = 0;
    private presentRevision = 0;
    private stopped = false;

    private readonly onFocusChange = (): void => this.present();

    constructor(options: BridgePageClientOptions = {}) {
        this.windowRef = options.window ?? window;
        this.documentRef = options.document ?? document;
        this.tabId = this.createTabId();
        this.edition = this.windowRef.location.protocol === 'dsh-app:' ? 'desktop' : 'web';
        const title = String(this.documentRef.title || '').replace(/^●\s*/u, '').trim();
        this.label = title === '' ? 'DSH 页面' : title;
    }

    get currentStage(): string {
        return this.stageValue;
    }

    start(): void {
        this.windowRef.addEventListener('focus', this.onFocusChange);
        this.windowRef.addEventListener('blur', this.onFocusChange);
        this.windowRef.addEventListener('online', this.onFocusChange);
        this.documentRef.addEventListener('visibilitychange', this.onFocusChange);
        this.watchTitle();
        // Periodic reconciliation: a long-lived SSE connection survives system
        // sleep, so without this the host would trust a possibly stale report
        // until the page reloads.
        this.presentTimer = setInterval(() => {
            if (this.es !== null) this.present();
        }, PRESENT_INTERVAL_MS);
        void this.probeAndConnect();
    }

    dispose(): void {
        this.stopped = true;
        this.windowRef.removeEventListener('focus', this.onFocusChange);
        this.windowRef.removeEventListener('blur', this.onFocusChange);
        this.windowRef.removeEventListener('online', this.onFocusChange);
        this.documentRef.removeEventListener('visibilitychange', this.onFocusChange);
        this.titleObserver?.disconnect();
        this.titleObserver = null;
        if (this.flashTimer !== undefined) clearTimeout(this.flashTimer);
        this.flashTimer = undefined;
        if (this.probeTimer !== undefined) clearTimeout(this.probeTimer);
        this.probeTimer = undefined;
        if (this.presentTimer !== undefined) clearInterval(this.presentTimer);
        this.presentTimer = undefined;
        this.es?.close();
        this.es = null;
        this.bindingVersion += 1;
        this.bound = null;
        this.processed.clear();
    }

    setStage(stage: string): void {
        this.stageValue = stage;
    }

    note(where: string, error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        this.noteValue = `${where}: ${message}`.slice(0, 280);
        console.warn(`[dsh-add-to-terminal] ${this.noteValue}`);
    }

    setDraft(draft: unknown): void {
        this.draft = typeof draft === 'string' ? draft : '';
    }

    setLabel(next: string): void {
        if (this.label === next) return;
        this.label = next;
        this.present();
    }

    /**
     * Bind this seat's composer and return a release function tied to this
     * exact binding. A cleanup from an old/remounted seat therefore cannot
     * clear a newer binding that happens to share the same sessionId.
     */
    bindComposer(sessionId: string | null, inputActions: InputActionsLike | undefined): () => void {
        const binding = ++this.bindingVersion;
        this.bound = inputActions === undefined ? null : { sessionId, inputActions };
        this.stageValue = inputActions === undefined ? 'seated-no-actions' : 'seated';
        this.present();
        return () => {
            if (this.bindingVersion !== binding) return;
            this.bindingVersion += 1;
            this.bound = null;
            this.stageValue = 'unseated';
            this.present();
        };
    }

    /**
     * One stream identity per BridgePageClient instance. Keeping this in memory
     * (instead of sessionStorage) stops duplicate modules or injected script
     * contexts on the same page from sharing a tabId and evicting each other's
     * SSE connection forever. Reconnects of this instance keep the same id.
     */
    private createTabId(): string {
        try {
            if (typeof this.windowRef.crypto?.randomUUID === 'function') {
                const compact = this.windowRef.crypto.randomUUID().replace(/-/g, '').slice(0, 8);
                if (compact.length === 8) return compact;
            }
        } catch {
            // Fall through to the random suffix below.
        }
        return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    }

    private post(path: string, payload: unknown): void {
        try {
            const request = fetch(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                keepalive: true,
            });
            void request.catch(() => undefined);
        } catch {
            // The bridge simply reports nothing when fetch is unavailable.
        }
    }

    private present(): void {
        this.presentRevision = Math.max(Date.now(), this.presentRevision + 1);
        this.post(API_ROUTES.present, {
            tabId: this.tabId,
            revision: this.presentRevision,
            label: this.label,
            writable: this.bound !== null,
            sessionId: this.bound === null ? null : this.bound.sessionId,
            edition: this.edition,
            client: __PLUGIN_VERSION__,
            stage: this.stageValue,
            note: this.noteValue,
            focused: typeof this.documentRef.hasFocus === 'function' ? this.documentRef.hasFocus() : true,
        });
    }

    private ack(nonce: string, ok: boolean, reason?: string): void {
        this.post(API_ROUTES.ack, { nonce, ok, ...(reason === undefined ? {} : { reason }) });
    }

    private scheduleProbe(): void {
        if (this.stopped || this.probeTimer !== undefined) return;
        const delay = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, PROBE_MAX_MS);
        this.probeTimer = setTimeout(() => {
            this.probeTimer = undefined;
            void this.probeAndConnect();
        }, delay);
    }

    /**
     * Open a stream only after the backend proves it serves this bridge. Without
     * the probe, an in-app fallback could answer with HTML and trigger a hot
     * EventSource retry loop that starves the page's connection budget.
     */
    private async probeAndConnect(): Promise<void> {
        if (this.stopped || this.es !== null) return;
        let ready = false;
        try {
            const response = await fetch(API_ROUTES.info, { cache: 'no-store' });
            if (response.ok) {
                const payload = await response.json() as unknown;
                ready = isInfoResponse(payload) && isProtocolCompatible(payload.protocol);
            }
        } catch {
            ready = false;
        }
        if (this.stopped) return;
        if (!ready) {
            this.scheduleProbe();
            return;
        }
        this.backoffMs = PROBE_MIN_MS;
        this.openStream();
    }

    private openStream(): void {
        if (this.stopped || this.es !== null) return;
        let es: EventSource;
        try {
            es = new EventSource(`${API_ROUTES.stream}?tabId=${encodeURIComponent(this.tabId)}`);
        } catch {
            this.scheduleProbe();
            return;
        }
        this.es = es;
        es.addEventListener('hello', (event) => {
            try {
                const hello = parseStreamHello(JSON.parse(String((event as MessageEvent).data)));
                if (hello === undefined || !isProtocolCompatible(hello.protocol)) {
                    this.note('hello', new Error('incompatible stream hello'));
                }
            } catch (error) {
                this.note('hello', error);
            }
            this.present();
        });
        es.addEventListener('open', () => {
            this.backoffMs = PROBE_MIN_MS;
            this.present();
        });
        es.addEventListener('item', (event) => {
            let payload: StreamItem | undefined;
            try {
                payload = parseStreamItem(JSON.parse(String((event as MessageEvent).data)));
            } catch {
                return;
            }
            if (payload === undefined) return;
            this.deliverItem(payload);
        });
        es.onerror = () => {
            try { es.close(); } catch { /* already closed */ }
            if (this.es === es) this.es = null;
            this.scheduleProbe();
        };
    }

    private decorate(text: string): string {
        return this.draft !== '' && !/\s$/u.test(this.draft) ? `\n${text}` : text;
    }

    private writeDraft(text: string): boolean {
        const bound = this.bound;
        if (bound === null) return false;
        const actions = bound.inputActions;
        if (typeof actions.captureInsertion !== 'function' || typeof actions.insertText !== 'function') return false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                const span = actions.captureInsertion();
                if (actions.insertText(text, span)) return true;
            } catch {
                return false;
            }
        }
        return false;
    }

    private deliverItem(item: StreamItem): void {
        const duplicate = this.processed.get(item.nonce);
        if (duplicate !== undefined) {
            this.ack(item.nonce, duplicate.ok, duplicate.reason);
            return;
        }

        let result: DeliveryResult;
        if (this.bound === null) {
            result = { ok: false, reason: 'no-composer' };
        } else if (this.writeDraft(this.decorate(item.text))) {
            result = { ok: true };
            this.flashTitle();
        } else {
            result = { ok: false, reason: 'insert-failed' };
        }
        this.processed.set(item.nonce, result);
        while (this.processed.size > MAX_PROCESSED) {
            const oldest = this.processed.keys().next().value as string | undefined;
            if (oldest === undefined) break;
            this.processed.delete(oldest);
        }
        this.ack(item.nonce, result.ok, result.reason);
    }

    private flashTitle(): void {
        if (!this.documentRef.title.startsWith('● ')) {
            this.documentRef.title = `● ${this.documentRef.title}`;
        }
        if (this.flashTimer !== undefined) clearTimeout(this.flashTimer);
        this.flashTimer = setTimeout(() => {
            this.flashTimer = undefined;
            if (this.documentRef.title.startsWith('● ')) {
                this.documentRef.title = this.documentRef.title.slice(2);
            }
        }, FLASH_MS);
    }

    private watchTitle(): void {
        if (typeof MutationObserver === 'undefined') return;
        const titleElement = this.documentRef.querySelector('title');
        if (titleElement === null) return;
        this.titleObserver = new MutationObserver(() => {
            if (this.bound === null) {
                const title = String(this.documentRef.title || '').replace(/^●\s*/u, '').trim();
                const next = title === '' ? 'DSH 页面' : title;
                if (next !== this.label) {
                    this.label = next;
                    this.present();
                }
            }
        });
        this.titleObserver.observe(titleElement, { childList: true, characterData: true, subtree: true });
    }
}
