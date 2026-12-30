/**
 * Client-half harness: loads the real bundled client.js in isolated stub
 * environments. Covers the current DSH 0.3 page contract:
 *   - /v1/info gates the SSE stream
 *   - no implicit write queue: an unbound page rejects immediately
 *   - idempotent writes by delivery nonce
 *   - refusals are acknowledged
 *   - dsh-app pages report the desktop edition
 */
const fs = require('node:fs');
const path = require('node:path');

const CLIENT_PATH = path.join(__dirname, '..', 'lib', 'client.js');
const SOURCE = fs.readFileSync(CLIENT_PATH, 'utf8');
const checks = [];
function check(name, condition, detail) {
    checks.push({ name, ok: condition === true, detail });
    console.log(`${condition === true ? 'PASS' : 'FAIL'}  ${name}${condition === true ? '' : `  -> ${JSON.stringify(detail)}`}`);
}

function tick() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

async function settle(times = 6) {
    for (let index = 0; index < times; index += 1) await tick();
}

function waitUntil(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise((resolve) => {
        const step = () => {
            if (predicate()) {
                resolve(true);
                return;
            }
            if (Date.now() - started > timeoutMs) {
                resolve(false);
                return;
            }
            setTimeout(step, 25);
        };
        step();
    });
}

function createHarness(options = {}) {
    const protocol = options.protocol ?? 'http:';
    const title = options.title ?? 'My Session';
    const storage = new Map();
    const fetchCalls = [];
    const loadedRef = { module: null };
    const React = {
        createElement: (type, props) => ({ type, props }),
        useEffect: () => undefined,
    };

    class FakeEventSource {
        constructor(url) {
            this.url = url;
            this.handlers = new Map();
            this.closed = false;
            this.onerror = undefined;
            FakeEventSource.instances.push(this);
        }
        addEventListener(type, listener) {
            const list = this.handlers.get(type) ?? [];
            list.push(listener);
            this.handlers.set(type, list);
        }
        emit(type, payload) {
            for (const listener of this.handlers.get(type) ?? []) {
                const event = payload === undefined ? {} : { data: JSON.stringify(payload) };
                listener(event);
            }
        }
        close() {
            this.closed = true;
        }
    }
    FakeEventSource.instances = [];

    let uuidCounter = 0;
    const windowStub = {
        __ModuleLoader__: {
            load: (definition) => { loadedRef.module = definition; },
        },
        location: { protocol },
        sessionStorage: {
            getItem: (key) => (storage.has(key) ? storage.get(key) : null),
            setItem: (key, value) => storage.set(key, value),
        },
        crypto: {
            randomUUID: () => {
                uuidCounter += 1;
                return `abcd${String(uuidCounter).padStart(4, '0')}-0000-4000-8000-000000000000`;
            },
        },
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    const documentStub = {
        title,
        visibilityState: 'visible',
        hasFocus: () => true,
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelector: () => null,
    };

    const localFetch = async (url, init) => {
        const target = String(url);
        fetchCalls.push({ url: target, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
        if (target.endsWith('/v1/info')) {
            if (options.infoReady === false) {
                return { ok: true, json: async () => ({ ok: false }) };
            }
            return {
                ok: true,
                json: async () => ({
                    ok: true,
                    bridge: 'dsh-add-to-terminal',
                    protocol: 1,
                    schema: 3,
                    instanceId: 'test-instance',
                    edition: protocol === 'dsh-app:' ? 'desktop' : 'web',
                    pluginVersion: '0.4.0',
                    route: '/dsh-add-to-terminal',
                    time: Date.now(),
                }),
            };
        }
        return { ok: true, json: async () => ({ ok: true, protocol: 1 }) };
    };

    const navigatorStub = { userAgent: 'test-harness' };
    // The bundle is an IIFE that reads window.__ModuleLoader__ at load time.
    new Function('window', 'document', 'navigator', 'EventSource', 'fetch', SOURCE)(
        windowStub,
        documentStub,
        navigatorStub,
        FakeEventSource,
        localFetch,
    );
    if (loadedRef.module === null) throw new Error('client bundle did not register with the module loader');
    const clientModule = loadedRef.module.factory((name) => {
        if (name === 'react') return React;
        throw new Error(`unexpected require: ${name}`);
    });

    let occupant = null;
    let registration = null;
    const slots = options.noSlots === true ? undefined : {
        inject: (key, callback) => {
            check('client: inject targets conversation.input.left', key === 'conversation.input.left', key);
            return callback();
        },
        register: (options, component) => {
            registration = options;
            occupant = component;
            return () => { occupant = null; };
        },
    };
    const effectCleanups = [];
    const effectLabels = [];
    let effectCalls = 0;
    const ctx = {
        effect: (execute, label) => {
            effectCalls += 1;
            effectLabels.push(label ?? '');
            const cleanup = execute();
            if (typeof cleanup !== 'function') return () => {};
            let called = false;
            const once = () => {
                if (called) return;
                called = true;
                return cleanup();
            };
            effectCleanups.push(once);
            return once;
        },
    };
    if (slots !== undefined) ctx.slots = slots;
    const applyResult = clientModule.apply(ctx);
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        try { applyResult?.(); } catch { /* already disposed */ }
        for (const cleanup of effectCleanups.splice(0).reverse()) {
            try { cleanup(); } catch { /* already disposed */ }
        }
    };

    function applyInstance() {
        const effects = [];
        const instanceSlots = {
            inject: (_key, callback) => callback(),
            register: () => () => {},
        };
        const result = clientModule.apply({
            slots: instanceSlots,
            effect: (execute) => {
                const cleanup = execute();
                if (typeof cleanup !== 'function') return () => {};
                let called = false;
                const once = () => {
                    if (called) return;
                    called = true;
                    return cleanup();
                };
                effects.push(once);
                return once;
            },
        });
        return () => {
            try { result?.(); } catch { /* already disposed */ }
            for (const cleanup of effects.splice(0).reverse()) {
                try { cleanup(); } catch { /* already disposed */ }
            }
        };
    }

    function lastFetch(suffix) {
        for (let index = fetchCalls.length - 1; index >= 0; index -= 1) {
            if (fetchCalls[index].url.endsWith(suffix)) return fetchCalls[index].body;
        }
        return undefined;
    }
    function countFetch(suffix) {
        return fetchCalls.filter((call) => call.url.endsWith(suffix)).length;
    }

    function mountSeat(props) {
        const effects = [];
        React.useEffect = (effect) => {
            effects.push(effect);
        };
        occupant(props);
        const cleanups = effects.map((effect) => effect()).filter((value) => typeof value === 'function');
        return () => {
            for (const cleanup of cleanups.reverse()) cleanup();
        };
    }

    return {
        window: windowStub,
        document: documentStub,
        module: clientModule,
        get registration() { return registration; },
        get occupant() { return occupant; },
        get eventSources() { return FakeEventSource.instances; },
        get fetchCalls() { return fetchCalls; },
        get storage() { return storage; },
        get effectCalls() { return effectCalls; },
        get effectLabels() { return effectLabels; },
        lastFetch,
        countFetch,
        mountSeat,
        applyInstance,
        dispose,
    };
}

async function openConnected(harness) {
    await waitUntil(() => harness.eventSources.length === 1, 2000);
    return harness.eventSources[0];
}

async function main() {
    // ------------------------------------------------------- web session ---
    const web = createHarness({ title: 'My Session' });
    const stream = await openConnected(web);
    check('client: registers a module with the package name', web.module.name === 'dsh-add-to-terminal' && web.module.inject.includes('slots'), {
        name: web.module.name,
        inject: web.module.inject,
    });
    check('client: opens a stream only after a compatible /info', stream !== undefined, web.fetchCalls);
    check('client: registers into conversation.input.left', web.registration?.name === 'conversation.input.left'
        && web.registration?.id === 'dsh-add-to-terminal'
        && web.registration?.order === 95, web.registration);
    const connectedTabId = new URL(`http://x${stream.url}`).searchParams.get('tabId');
    check('client: stream URL carries a per-instance tabId', typeof connectedTabId === 'string'
        && connectedTabId.length === 8
        && !web.storage.has('dsh-add-to-terminal.tabId'), stream.url);
    check('client: page bridge cleanup is owned by ctx.effect', web.effectCalls === 1
        && web.effectLabels.some((label) => label.includes('dsh-add-to-terminal')), {
        calls: web.effectCalls,
        labels: web.effectLabels,
    });

    stream.emit('hello', {
        tabId: connectedTabId,
        route: '/dsh-add-to-terminal',
        instanceId: 'test-instance',
        edition: 'web',
        protocol: 1,
    });
    await tick();
    check('client: reports writable=false before a composer mounts', web.lastFetch('/v1/present')?.writable === false, web.lastFetch('/v1/present'));
    check('client: reports the web edition', web.lastFetch('/v1/present')?.edition === 'web', web.lastFetch('/v1/present'));
    check('client: falls back to the page title for its label', web.lastFetch('/v1/present')?.label === 'My Session', web.lastFetch('/v1/present'));
    const unboundRevision = web.lastFetch('/v1/present')?.revision;

    // No implicit queue: an item received without a composer is refused now.
    stream.emit('item', { nonce: 'unbound-1', text: '@queued.ts:1', ts: Date.now() });
    await tick();
    check('client: rejects an item without a composer instead of queueing it', web.lastFetch('/v1/ack')?.ok === false
        && web.lastFetch('/v1/ack')?.reason === 'no-composer', web.lastFetch('/v1/ack'));

    // Mount a composer binding. Existing rejected delivery is not replayed.
    const writes = [];
    let insertResult = true;
    const inputActions = {
        captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }),
        insertText: (text) => {
            writes.push(text);
            return insertResult;
        },
    };
    let draft = '';
    const sessions = {
        byId: {
            s1: {
                id: 's1',
                cwd: path.join('E:', 'code3', 'docs.10coding-demos'),
                title: '线性代数讲义',
                displayTitle: '线性代数讲义',
            },
        },
    };
    const props = {
        sessionId: 's1',
        inputActions,
        useInput: (selector) => selector({ draft }),
        useSessions: (selector) => selector(sessions),
    };
    let unmount = web.mountSeat(props);
    await tick();
    check('client: mounting the composer reports writable=true', web.lastFetch('/v1/present')?.writable === true, web.lastFetch('/v1/present'));
    check('client: session label is 工作区 · 标题', web.lastFetch('/v1/present')?.label === 'docs.10coding-demos · 线性代数讲义', web.lastFetch('/v1/present'));
    check('client: the label carries no browser name or tab id', !/Chrome|Edge|Firefox|Safari|Opera|#/u.test(web.lastFetch('/v1/present')?.label ?? ''), web.lastFetch('/v1/present')?.label);
    check('client: no queued write is replayed on mount', writes.length === 0, writes);
    const boundPresent = web.lastFetch('/v1/present');
    check('client: present carries a monotonic revision', Number.isSafeInteger(unboundRevision)
        && Number.isSafeInteger(boundPresent?.revision)
        && boundPresent.revision > unboundRevision, { unboundRevision, boundRevision: boundPresent?.revision });

    stream.emit('item', { nonce: 'n1', text: '@second.ts:2', ts: Date.now() });
    await tick();
    check('client: writes text into the bound composer', writes[0] === '@second.ts:2', writes);
    check('client: acks a successful write', web.lastFetch('/v1/ack')?.nonce === 'n1' && web.lastFetch('/v1/ack')?.ok === true, web.lastFetch('/v1/ack'));
    check('client: marks the page title after a write', web.document.title.startsWith('● '), web.document.title);

    // Same delivery nonce is idempotent.
    const writesAfterSuccess = writes.length;
    stream.emit('item', { nonce: 'n1', text: '@second.ts:2', ts: Date.now() });
    await tick();
    check('client: the same delivery nonce is not written twice', writes.length === writesAfterSuccess, writes);
    check('client: the duplicate is acknowledged again', web.lastFetch('/v1/ack')?.nonce === 'n1' && web.lastFetch('/v1/ack')?.ok === true, web.lastFetch('/v1/ack'));

    // Non-empty draft receives a newline separator.
    draft = 'please review';
    unmount();
    unmount = web.mountSeat(props);
    await tick();
    writes.length = 0;
    stream.emit('item', { nonce: 'n2', text: '@third.ts:3', ts: Date.now() });
    await tick();
    check('client: appends with a newline when the draft is not empty', writes[0] === '\n@third.ts:3', writes);
    check('client: flashes the marker without leaking it into the label', !/●/u.test(web.lastFetch('/v1/present')?.label ?? ''), web.lastFetch('/v1/present')?.label);

    // A refusing insert is acknowledged as a failure, not silently dropped.
    insertResult = false;
    stream.emit('item', { nonce: 'n3', text: '@fourth.ts:4', ts: Date.now() });
    await tick();
    check('client: reports a refused insert', web.lastFetch('/v1/ack')?.nonce === 'n3'
        && web.lastFetch('/v1/ack')?.ok === false
        && web.lastFetch('/v1/ack')?.reason === 'insert-failed', web.lastFetch('/v1/ack'));

    // Unmount: report not writable; a fresh delivery is rejected immediately.
    insertResult = true;
    unmount();
    await tick();
    check('client: unmount reports writable=false', web.lastFetch('/v1/present')?.writable === false, web.lastFetch('/v1/present'));
    stream.emit('item', { nonce: 'n4', text: '@fifth.ts:5', ts: Date.now() });
    await tick();
    check('client: an item after unmount is rejected', web.lastFetch('/v1/ack')?.nonce === 'n4'
        && web.lastFetch('/v1/ack')?.ok === false
        && web.lastFetch('/v1/ack')?.reason === 'no-composer', web.lastFetch('/v1/ack'));

    // Stream errors are self-managed: close now, do not reconnect immediately.
    const beforeError = web.eventSources.length;
    stream.onerror?.();
    check('client: a stream error closes that stream', stream.closed === true, stream.closed);
    await settle(4);
    check('client: a stream error does not reconnect immediately', web.eventSources.length === beforeError, web.eventSources.length);
    web.dispose();

    // -------------------------------------------------- probe safety ------
    const noBridge = createHarness({ infoReady: false });
    await settle(8);
    check('client: no stream opens while /v1/info is not a compatible bridge', noBridge.eventSources.length === 0, noBridge.eventSources.length);
    noBridge.dispose();

    // ------------------------------------------------------ desktop ------
    const desktop = createHarness({ protocol: 'dsh-app:', title: 'Desktop Session' });
    const desktopStream = await openConnected(desktop);
    desktopStream.emit('hello', {
        tabId: 'desk0001',
        route: '/dsh-add-to-terminal',
        instanceId: 'test-instance',
        edition: 'desktop',
        protocol: 1,
    });
    await tick();
    check('client: a dsh-app page opens its stream', desktopStream !== undefined, desktop.eventSources.length);
    check('client: reports the desktop edition on dsh-app://app', desktop.lastFetch('/v1/present')?.edition === 'desktop', desktop.lastFetch('/v1/present'));
    desktop.dispose();
    check('client: dispose closes the stream through ctx.effect', desktopStream.closed === true, desktopStream.closed);

    // ------------------------------------------------ no-slots realm ------
    const noSlots = createHarness({ noSlots: true });
    await settle(8);
    check('client: a context without slots does not start the bridge', noSlots.eventSources.length === 0
        && noSlots.fetchCalls.length === 0
        && noSlots.effectCalls === 0, {
        streams: noSlots.eventSources.length,
        fetches: noSlots.fetchCalls.length,
        effects: noSlots.effectCalls,
    });
    noSlots.dispose();

    // ---------------------------------------- duplicate page instances ---
    const multi = createHarness({ title: 'Multi Session' });
    const multiFirst = await openConnected(multi);
    const disposeSecond = multi.applyInstance();
    const secondReady = await waitUntil(() => multi.eventSources.length === 2, 2000);
    const multiSecond = secondReady ? multi.eventSources[1] : undefined;
    const multiFirstId = new URL(`http://x${multiFirst.url}`).searchParams.get('tabId');
    const multiSecondId = multiSecond === undefined ? null : new URL(`http://x${multiSecond.url}`).searchParams.get('tabId');
    check('client: duplicate instances on one page use distinct tabIds', multiSecond !== undefined
        && typeof multiFirstId === 'string'
        && typeof multiSecondId === 'string'
        && multiFirstId !== multiSecondId, { first: multiFirstId, second: multiSecondId });
    check('client: duplicate instances do not end each other\'s stream', multiSecond !== undefined
        && multiFirst.closed === false
        && multiSecond.closed === false, { firstClosed: multiFirst.closed, secondClosed: multiSecond?.closed });
    disposeSecond();
    multi.dispose();

    // ------------------------------------------ overlapping seat lifetimes -
    const overlap = createHarness({ title: 'Overlap Session' });
    const overlapStream = await openConnected(overlap);
    overlapStream.emit('hello', {
        tabId: 'overlap1',
        route: '/dsh-add-to-terminal',
        instanceId: 'test-instance',
        edition: 'web',
        protocol: 1,
    });
    await tick();
    const writesA = [];
    const writesB = [];
    const seatProps = (writes) => ({
        sessionId: 's1',
        inputActions: {
            captureInsertion: () => ({ start: 0, end: 0 }),
            insertText: (text) => {
                writes.push(text);
                return true;
            },
        },
        useInput: (selector) => selector({ draft: '' }),
        useSessions: (selector) => selector({ byId: {} }),
    });
    const unmountA = overlap.mountSeat(seatProps(writesA));
    const unmountB = overlap.mountSeat(seatProps(writesB));
    await tick();
    const presentCountBeforeCleanup = overlap.countFetch('/v1/present');
    unmountA();
    await tick();
    check('client: an old seat cleanup is ignored after a newer bind', overlap.countFetch('/v1/present') === presentCountBeforeCleanup
        && overlap.lastFetch('/v1/present')?.writable === true, {
        before: presentCountBeforeCleanup,
        after: overlap.countFetch('/v1/present'),
        present: overlap.lastFetch('/v1/present'),
    });
    overlapStream.emit('item', { nonce: 'overlap-n1', text: '@overlap.ts:1', ts: Date.now() });
    await tick();
    check('client: the newer seat remains the write target', writesB.length === 1
        && writesA.length === 0
        && overlap.lastFetch('/v1/ack')?.ok === true, { writesA, writesB });
    unmountB();
    overlap.dispose();

    // ------------------------------------------------ periodic present ----
    const originalSetInterval = global.setInterval;
    const originalClearInterval = global.clearInterval;
    const intervalHandles = [];
    global.setInterval = (callback) => {
        const handle = { callback, cleared: false };
        intervalHandles.push(handle);
        return handle;
    };
    global.clearInterval = (handle) => {
        if (handle !== undefined && handle !== null) handle.cleared = true;
    };
    let periodic;
    try {
        periodic = createHarness({ title: 'Periodic Session' });
        const periodicStream = await openConnected(periodic);
        periodicStream.emit('hello', {
            tabId: 'periodic',
            route: '/dsh-add-to-terminal',
            instanceId: 'test-instance',
            edition: 'web',
            protocol: 1,
        });
        await tick();
        const handle = intervalHandles[intervalHandles.length - 1];
        const beforeCount = periodic.countFetch('/v1/present');
        const beforeRevision = periodic.lastFetch('/v1/present')?.revision;
        await handle.callback();
        await tick();
        const afterCount = periodic.countFetch('/v1/present');
        const afterRevision = periodic.lastFetch('/v1/present')?.revision;
        check('client: a periodic present reconciles stale host state', afterCount === beforeCount + 1
            && typeof afterRevision === 'number'
            && afterRevision > beforeRevision, { beforeCount, afterCount, beforeRevision, afterRevision });
        periodic.dispose();
        check('client: dispose clears the periodic present interval', handle.cleared === true, handle);
    } finally {
        if (periodic !== undefined) periodic.dispose();
        global.setInterval = originalSetInterval;
        global.clearInterval = originalClearInterval;
    }

    const failed = checks.filter((entry) => entry.ok !== true);
    console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
    process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
    console.error('[client suite failure]', error);
    process.exitCode = 1;
});
