/**
 * Extension-side offline suite. It runs the real bundled adapters from
 * out-test/test-api.js against fake loopback DSH hosts and temp discovery
 * files. No VS Code process and no real DSH installation are involved.
 */
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');
const protocol = require('@add-to-terminal/protocol');

const checks = [];
function check(name, condition, detail) {
    checks.push({ name, ok: condition === true, detail });
    console.log(`${condition === true ? 'PASS' : 'FAIL'}  ${name}${condition === true ? '' : `  -> ${JSON.stringify(detail)}`}`);
}

// ------------------------------------------------------------ vscode stub --
const opened = [];
let activeTerminal;
const createdTerminals = [];
const createdStatusBarItems = [];
const vscodeStub = {
    Uri: { parse: (value) => ({ toString: () => value, fsPath: value }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    env: {
        openExternal: async (uri) => {
            opened.push(uri.toString());
            return true;
        },
    },
    window: {
        get activeTerminal() { return activeTerminal; },
        set activeTerminal(value) { activeTerminal = value; },
        get terminals() { return createdTerminals; },
        onDidChangeActiveTerminal: () => ({ dispose: () => undefined }),
        onDidCloseTerminal: () => ({ dispose: () => undefined }),
        createTerminal: (name) => {
            const terminal = {
                name,
                shown: 0,
                sent: [],
                show() { this.shown += 1; },
                sendText(text, execute) { this.sent.push({ text, execute }); },
                dispose() {},
            };
            createdTerminals.push(terminal);
            return terminal;
        },
        createStatusBarItem: () => {
            const item = {
                text: '',
                tooltip: undefined,
                command: undefined,
                shown: false,
                disposed: false,
                show() { this.shown = true; },
                dispose() { this.disposed = true; },
            };
            createdStatusBarItems.push(item);
            return item;
        },
    },
    workspace: {
        getConfiguration: () => ({ get: () => undefined }),
        onDidChangeConfiguration: () => ({ dispose: () => undefined }),
    },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};

const api = require(path.join(__dirname, '..', 'out-test', 'test-api.js'));

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'add-to-terminal-extension-'));
const API = protocol.API_ROUTES;
const TOKEN_HEADER = protocol.TOKEN_HEADER;
const BRIDGE_NAME = protocol.BRIDGE_NAME;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeSettings(overrides = {}) {
    return {
        getDestination: () => 'dsh',
        getFallbackToTerminal: () => true,
        getPathFormat: () => 'relative',
        getDshPathStyle: () => 'relative',
        getDshFocus: () => false,
        getDshUrl: () => '',
        getDshToken: () => '',
        ...overrides,
    };
}

function makeMemento(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        values,
        store: {
            get: (key, defaultValue) => (values.has(key) ? values.get(key) : defaultValue),
            update: async (key, value) => {
                values.set(key, value);
            },
        },
    };
}

const noopLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };

function json(res, payload, status = 200) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
    res.end(body);
}

function pageTarget(edition, label) {
    return {
        tabId: 'tab-1',
        label,
        writable: true,
        sessionId: 'session-1',
        edition,
        client: '0.4.0',
        stage: 'seated',
        note: null,
        focused: true,
        connectedAt: 1,
        lastFocusAt: 2,
    };
}

async function startBridge(options = {}) {
    const instanceId = options.instanceId ?? `instance-${Math.random().toString(36).slice(2, 8)}`;
    const edition = options.edition ?? 'desktop';
    const token = options.token ?? 't'.repeat(48);
    const label = options.label ?? 'docs.10coding-demos · 线性代数讲义';
    const target = pageTarget(edition, label);
    const state = {
        infoMode: options.infoMode ?? 'ok',
        statusMode: options.statusMode ?? 'ready',
        contextMode: options.contextMode ?? 'ok',
        pushMode: options.pushMode ?? 'ok',
        cwd: options.cwd ?? process.cwd(),
        pushes: [],
        statusCalls: 0,
    };
    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname === API.info) {
            if (state.infoMode === 'auth') {
                res.writeHead(401, { 'content-type': 'text/plain' });
                res.end('unauthorized');
                return;
            }
            json(res, {
                ok: true,
                bridge: BRIDGE_NAME,
                protocol: state.infoMode === 'protocol' ? protocol.PROTOCOL_VERSION + 1 : protocol.PROTOCOL_VERSION,
                schema: protocol.DISCOVERY_SCHEMA,
                instanceId,
                edition,
                pluginVersion: '0.4.0',
                route: protocol.BRIDGE_ROUTE,
                time: Date.now(),
            });
            return;
        }
        if (req.headers[TOKEN_HEADER] !== token) {
            res.writeHead(401, { 'content-type': 'text/plain' });
            res.end('unauthorized');
            return;
        }
        if (url.pathname === API.status) {
            state.statusCalls += 1;
            if (state.statusMode === 'auth') {
                res.writeHead(401, { 'content-type': 'text/plain' });
                res.end('unauthorized');
                return;
            }
            json(res, {
                ok: true,
                protocol: protocol.PROTOCOL_VERSION,
                instanceId,
                target: state.statusMode === 'no-target' ? null : target,
                pageCount: state.statusMode === 'no-target' ? 1 : 1,
            });
            return;
        }
        if (url.pathname === API.context) {
            if (state.contextMode === 'auth') {
                res.writeHead(401, { 'content-type': 'text/plain' });
                res.end('unauthorized');
                return;
            }
            if (state.contextMode === 'no-page') {
                json(res, { ok: false, protocol: protocol.PROTOCOL_VERSION, instanceId, reason: 'no-page' });
                return;
            }
            if (state.contextMode === 'no-writable') {
                json(res, { ok: false, protocol: protocol.PROTOCOL_VERSION, instanceId, reason: 'no-writable-page' });
                return;
            }
            json(res, {
                ok: true,
                protocol: protocol.PROTOCOL_VERSION,
                instanceId,
                target,
                cwd: state.cwd,
            });
            return;
        }
        if (url.pathname === API.push) {
            const chunks = [];
            req.on('data', (chunk) => chunks.push(chunk));
            req.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                state.pushes.push({ body, token: req.headers[TOKEN_HEADER] });
                if (state.pushMode === 'auth') {
                    res.writeHead(401, { 'content-type': 'text/plain' });
                    res.end('unauthorized');
                    return;
                }
                if (state.pushMode === 'invalid') {
                    res.writeHead(200, { 'content-type': 'text/plain' });
                    res.end('not-json');
                    return;
                }
                if (state.pushMode === 'no-ack') {
                    json(res, {
                        ok: false,
                        protocol: protocol.PROTOCOL_VERSION,
                        delivered: false,
                        reason: 'no-ack',
                        instanceId,
                        tabId: target.tabId,
                        label: target.label,
                    });
                    return;
                }
                if (state.pushMode === 'no-page') {
                    json(res, {
                        ok: false,
                        protocol: protocol.PROTOCOL_VERSION,
                        delivered: false,
                        reason: 'no-page',
                        instanceId,
                    });
                    return;
                }
                json(res, {
                    ok: true,
                    protocol: protocol.PROTOCOL_VERSION,
                    delivered: true,
                    nonce: body.nonce,
                    instanceId,
                    tabId: target.tabId,
                    label: target.label,
                    sessionId: target.sessionId,
                });
            });
            return;
        }
        json(res, { ok: false, protocol: protocol.PROTOCOL_VERSION, error: 'not-found' }, 404);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    return {
        instanceId,
        edition,
        token,
        label,
        target,
        state,
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        close: async () => {
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        },
    };
}

function recordFor(bridge, overrides = {}) {
    const now = Date.now();
    return {
        schema: protocol.DISCOVERY_SCHEMA,
        protocol: protocol.PROTOCOL_VERSION,
        instanceId: bridge.instanceId,
        edition: bridge.edition,
        url: bridge.url,
        port: bridge.port,
        host: '127.0.0.1',
        token: bridge.token,
        route: protocol.BRIDGE_ROUTE,
        pid: process.pid,
        startedAt: now,
        updatedAt: now,
        pluginVersion: '0.4.0',
        ...overrides,
    };
}

function writeInstance(root, record) {
    const directory = path.join(root, 'instances');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${record.instanceId}.json`), JSON.stringify(record));
}

function slash(value) {
    return value.replace(/\\/g, '/');
}

// ------------------------------------------------------- rendering tests ---
function testRender() {
    const repo = path.resolve(os.tmpdir(), 'add-to-terminal-render-fixture');
    const cwd = path.join(repo, 'packages', 'app');
    const file = path.join(cwd, 'src', 'a.ts');
    const readme = path.join(repo, 'README.md');
    const spaceFile = path.join(repo, 'with space', 'b.ts');
    const item = {
        absolutePath: file,
        workspaceRelativePath: slash(path.relative(repo, file)),
        startLine: 9,
        endLine: 11,
        suffix: ' error: oops',
    };
    const readmeItem = { absolutePath: readme, workspaceRelativePath: 'README.md' };
    const spaceItem = { absolutePath: spaceFile, workspaceRelativePath: 'with space/b.ts' };

    check('render: terminal relative path + line range + suffix', api.renderTerminal([item], 'relative') === '`packages/app/src/a.ts:10-12` error: oops', api.renderTerminal([item], 'relative'));
    check('render: terminal absolute path', api.renderTerminal([readmeItem], 'absolute') === `\`${slash(readme)}\``, api.renderTerminal([readmeItem], 'absolute'));
    check('render: terminal basename', api.renderTerminal([readmeItem], 'basename') === '`README.md`', api.renderTerminal([readmeItem], 'basename'));
    check('render: terminal joins with comma-space', api.renderTerminal([readmeItem, spaceItem], 'relative') === '`README.md`, `with space/b.ts`', api.renderTerminal([readmeItem, spaceItem], 'relative'));

    const dshNested = api.renderDsh([item], cwd, 'relative');
    check('render: DSH path is relative to the session cwd', dshNested === '@src/a.ts:10-12 error: oops', { cwd, dshNested });
    check('render: DSH uses an absolute path outside the session', api.renderDsh([readmeItem], cwd, 'relative') === `@${slash(readme)}`, api.renderDsh([readmeItem], cwd, 'relative'));
    check('render: DSH quotes paths containing spaces', api.renderDsh([spaceItem], repo, 'relative') === '@"with space/b.ts"', api.renderDsh([spaceItem], repo, 'relative'));
    check('render: DSH without cwd uses absolute', api.renderDsh([item], undefined, 'relative') === `@${slash(file)}:10-12 error: oops`, api.renderDsh([item], undefined, 'relative'));
    check('render: DSH absolute styling', api.renderDsh([item], cwd, 'absolute') === `@${slash(file)}:10-12 error: oops`, api.renderDsh([item], cwd, 'absolute'));
    check('render: DSH joins references with newlines', api.renderDsh([item, readmeItem], cwd, 'relative').includes('\n'), api.renderDsh([item, readmeItem], cwd, 'relative'));
    check('render: editionText labels surfaces', api.editionText('desktop') === 'DSH 桌面版' && api.editionText('web') === 'DSH 网页版', [api.editionText('desktop'), api.editionText('web')]);
}

// ----------------------------------------------------- orchestrator tests --
async function testOrchestrator() {
    const repo = path.resolve(os.tmpdir(), 'add-to-terminal-orchestrator-fixture');
    const cwd = path.join(repo, 'packages', 'app');
    const item = { absolutePath: path.join(cwd, 'src', 'a.ts'), workspaceRelativePath: 'packages/app/src/a.ts', startLine: 0 };

    async function run(options) {
        const terminalCalls = [];
        const dshCalls = [];
        let cwdSeen;
        const terminal = {
            send: async (text) => {
                terminalCalls.push(text);
                return options.terminalResult ?? { ok: true, detail: '已发送到终端' };
            },
        };
        const dsh = {
            deliver: async (render) => {
                cwdSeen = cwd;
                dshCalls.push(render(cwdSeen));
                return options.dshResult ?? { ok: true, detail: '已插入 DSH 桌面版输入框（docs · s）' };
            },
        };
        const settings = makeSettings({
            getDestination: () => options.destination ?? 'dsh',
            getFallbackToTerminal: () => options.fallback ?? true,
        });
        const preference = { isPaused: () => options.paused === true };
        const orchestrator = new api.DeliveryOrchestrator(settings, terminal, dsh, preference);
        const report = await orchestrator.deliver([item]);
        return { report, terminalCalls, dshCalls };
    }

    let result = await run({ destination: 'terminal' });
    check('delivery: terminal destination skips DSH', result.dshCalls.length === 0 && result.terminalCalls.length === 1 && result.report.notices.length === 0, result);

    result = await run({ destination: 'dsh' });
    check('delivery: DSH success produces a status notice', result.report.dshDelivered === true
        && result.dshCalls.length === 1
        && result.terminalCalls.length === 0
        && result.report.notices[0]?.level === 'status'
        && result.report.notices[0]?.message.includes('已插入'), result.report.notices);

    result = await run({ destination: 'both' });
    check('delivery: both sends to DSH and terminal on success', result.report.dshDelivered === true
        && result.terminalCalls.length === 1
        && result.dshCalls.length === 1, result);

    result = await run({ destination: 'dsh', dshResult: { ok: false, detail: '没有打开的 DSH 页面。', unavailable: true } });
    check('delivery: unavailable DSH falls back quietly', result.terminalCalls.length === 1
        && result.report.notices.some((notice) => notice.level === 'status' && notice.message.includes('发往终端')), result.report.notices);

    result = await run({ destination: 'dsh', fallback: false, dshResult: { ok: false, detail: '没有打开的 DSH 页面。', unavailable: true } });
    check('delivery: unavailable DSH reports a warning when fallback is disabled', result.terminalCalls.length === 0
        && result.report.notices.some((notice) => notice.level === 'warning'), result.report.notices);

    result = await run({
        destination: 'both',
        dshResult: { ok: false, detail: 'DSH 投递未确认：超时', uncertain: true },
    });
    check('delivery: an uncertain write never fans out to the terminal', result.terminalCalls.length === 0
        && result.dshCalls.length === 1
        && result.report.notices.some((notice) => notice.level === 'warning' && notice.message.includes('未自动回退')), result);

    result = await run({ destination: 'dsh', fallback: true, dshResult: { ok: false, detail: 'bridge 401' } });
    check('delivery: definite failure with fallback writes terminal and warns', result.terminalCalls.length === 1
        && result.report.notices.some((notice) => notice.level === 'warning' && notice.message.includes('已回退到终端')), result.report.notices);

    result = await run({ destination: 'dsh', fallback: false, dshResult: { ok: false, detail: 'bridge 401' } });
    check('delivery: definite failure without fallback reports an error', result.terminalCalls.length === 0
        && result.report.notices.some((notice) => notice.level === 'error'), result.report.notices);

    result = await run({ destination: 'both', dshResult: { ok: false, detail: 'bridge 401' } });
    check('delivery: both reports DSH failure and still writes terminal', result.terminalCalls.length === 1
        && result.report.notices.some((notice) => notice.level === 'warning' && notice.message.includes('已同时发往终端')), result.report.notices);

    result = await run({ destination: 'dsh', paused: true });
    check('delivery: a global pause forces terminal delivery and skips DSH', result.terminalCalls.length === 1
        && result.dshCalls.length === 0
        && result.report.dshDelivered === false
        && result.report.notices.length === 0, result);

    result = await run({ destination: 'both', paused: true });
    check('delivery: a global pause wins over destination=both', result.terminalCalls.length === 1
        && result.dshCalls.length === 0, result);

    result = await run({ destination: 'dsh', fallback: false, paused: true });
    check('delivery: a global pause ignores fallbackToTerminal=false', result.terminalCalls.length === 1
        && result.dshCalls.length === 0
        && result.report.notices.length === 0, result);
}

// ------------------------------------------------------ terminal adapter ---
async function testTerminalSink() {
    const terminal = {
        shown: 0,
        sent: [],
        show() { this.shown += 1; },
        sendText(text, execute) { this.sent.push({ text, execute }); },
        dispose() {},
    };
    vscodeStub.window.activeTerminal = terminal;
    const sink = new api.TerminalSink();
    const result = await sink.send('`src/a.ts`');
    check('terminal: sends text without executing', result.ok === true && terminal.shown === 1
        && terminal.sent.length === 1
        && terminal.sent[0].text === '`src/a.ts`'
        && terminal.sent[0].execute === false, { result, terminal });
    sink.dispose();
    vscodeStub.window.activeTerminal = undefined;
}

// -------------------------------------------------------------- preference --
async function testPreference() {
    const memento = makeMemento();
    const preference = new api.DshDeliveryPreference(memento.store);
    check('preference: defaults to DSH enabled', preference.isPaused() === false, preference.isPaused());

    const events = [];
    const stopListening = preference.onDidChange((paused) => events.push(paused));
    await preference.setPaused(true);
    check('preference: pause is stored in the global state', preference.isPaused() === true
        && memento.values.get('addToTerminal.dshPaused') === true
        && events.join(',') === 'true', { values: [...memento.values.entries()], events });
    check('preference: the legacy disconnect key is not written', memento.values.has('addToTerminal.dshDisconnected') === false, [...memento.values.entries()]);

    const reloaded = new api.DshDeliveryPreference(memento.store);
    check('preference: a new extension instance reads the persisted global value', reloaded.isPaused() === true, reloaded.isPaused());

    await preference.setPaused(true);
    check('preference: setting the same value is a no-op', events.length === 1, events);

    await preference.toggle();
    check('preference: toggle resumes and clears the global flag', preference.isPaused() === false
        && memento.values.get('addToTerminal.dshPaused') === false
        && events.join(',') === 'true,false', events);

    stopListening();
    await preference.setPaused(true);
    check('preference: unsubscribing stops change notifications', events.length === 2, events);
    preference.dispose();
    reloaded.dispose();

    const failingMemento = makeMemento();
    const failingPreference = new api.DshDeliveryPreference({
        get: failingMemento.store.get,
        update: async () => {
            throw new Error('disk full');
        },
    });
    const failingEvents = [];
    failingPreference.onDidChange((paused) => failingEvents.push(paused));
    let rejected = false;
    try {
        await failingPreference.setPaused(true);
    } catch (error) {
        rejected = /disk full/u.test(error.message);
    }
    check('preference: a failed persistence rolls back immediately', rejected === true
        && failingPreference.isPaused() === false
        && failingEvents.join(',') === 'true,false', { rejected, failingEvents });
    failingPreference.dispose();
}

// ------------------------------------------------------------- status bar --
async function testStatusBar() {
    const originalSetInterval = global.setInterval;
    const originalClearInterval = global.clearInterval;
    const intervalHandles = [];
    let clearedIntervals = 0;
    global.setInterval = (callback) => {
        const handle = { callback, cleared: false };
        intervalHandles.push(handle);
        return handle;
    };
    global.clearInterval = (handle) => {
        if (handle !== undefined && handle !== null && handle.cleared !== true) {
            handle.cleared = true;
            clearedIntervals += 1;
        }
    };

    try {
        const memento = makeMemento();
        const preference = new api.DshDeliveryPreference(memento.store);
        let result = { kind: 'ready', edition: 'desktop', target: { label: 'docs · session' } };
        let calls = 0;
        const provider = {
            status: async () => {
                calls += 1;
                return result;
            },
        };
        const bar = new api.DshStatusBar(makeSettings(), preference, provider);
        const item = createdStatusBarItems[createdStatusBarItems.length - 1];
        const intervalsBefore = intervalHandles.length;
        bar.start();
        await sleep(0);

        check('statusbar: connected state shows the session and is click-to-pause', item.text === '$(plug) DSH 桌面版 已连接 · docs · session'
            && item.command === 'addToTerminal.toggleDsh'
            && item.shown === true, { text: item.text, command: item.command, shown: item.shown });
        check('statusbar: enabled state schedules one polling interval', intervalHandles.length === intervalsBefore + 1, intervalHandles.length - intervalsBefore);
        const timer = intervalHandles[intervalHandles.length - 1];

        result = { kind: 'no-target', edition: 'desktop', pageCount: 1 };
        await bar.refresh();
        await sleep(0);
        check('statusbar: a reachable bridge without an input is not shown as disconnected', item.text === '$(warning) DSH 已连接 · 无输入框', item.text);

        result = { kind: 'problem', edition: 'desktop', detail: 'HTTP 401' };
        await bar.refresh();
        await sleep(0);
        check('statusbar: auth/protocol failure is shown as a connection problem', item.text === '$(warning) DSH 连接异常'
            && String(item.tooltip).includes('HTTP 401'), item);

        result = { kind: 'unavailable', detail: '未发现 DSH' };
        await bar.refresh();
        await sleep(0);
        check('statusbar: a missing bridge is shown as not connected', item.text === '$(debug-disconnect) DSH 未连接', item.text);
        result = { kind: 'ready', edition: 'desktop', target: { label: 'docs · session' } };

        const callsBeforeTimer = calls;
        await timer.callback();
        await sleep(0);
        check('statusbar: the polling interval refreshes DSH state', calls === callsBeforeTimer + 1, { before: callsBeforeTimer, after: calls });

        await preference.toggle();
        await sleep(0);
        check('statusbar: pausing stops polling and shows terminal-only', item.text === '$(debug-disconnect) DSH 已关闭 · 仅终端'
            && timer.cleared === true, { text: item.text, cleared: timer.cleared });
        const callsAtPause = calls;
        await timer.callback();
        await sleep(0);
        check('statusbar: a stale poll does not touch DSH while paused', calls === callsAtPause, { callsAtPause, calls });

        await preference.toggle();
        await sleep(0);
        check('statusbar: resuming restarts polling and shows the session again', item.text.includes('已连接')
            && item.command === 'addToTerminal.toggleDsh', item.text);
        check('statusbar: resuming creates a new polling interval', intervalHandles.length === intervalsBefore + 2, intervalHandles.length - intervalsBefore);

        const intervalsAtTerminal = intervalHandles.length;
        const callsAtTerminal = calls;
        const terminalPreference = new api.DshDeliveryPreference(makeMemento().store);
        const terminalBar = new api.DshStatusBar(makeSettings({ getDestination: () => 'terminal' }), terminalPreference, provider);
        const terminalItem = createdStatusBarItems[createdStatusBarItems.length - 1];
        terminalBar.start();
        await sleep(0);
        check('statusbar: destination=terminal shows terminal mode without a toggle', terminalItem.text === '$(terminal) 终端模式'
            && terminalItem.command === undefined, { text: terminalItem.text, command: terminalItem.command });
        check('statusbar: destination=terminal does not poll DSH', intervalHandles.length === intervalsAtTerminal
            && calls === callsAtTerminal, { intervalDelta: intervalHandles.length - intervalsAtTerminal, callsDelta: calls - callsAtTerminal });
        await terminalPreference.setPaused(true);
        await sleep(0);
        check('statusbar: destination=terminal takes precedence over the paused preference', terminalItem.text === '$(terminal) 终端模式'
            && terminalItem.command === undefined, { text: terminalItem.text, command: terminalItem.command });

        const slowMemento = makeMemento();
        const slowPreference = new api.DshDeliveryPreference(slowMemento.store);
        const pending = [];
        const slowBar = new api.DshStatusBar(makeSettings(), slowPreference, {
            status: () => new Promise((resolve) => { pending.push(resolve); }),
        });
        const slowItem = createdStatusBarItems[createdStatusBarItems.length - 1];
        slowBar.start();
        await sleep(0);
        const pendingCount = pending.length;
        await slowPreference.toggle();
        await sleep(0);
        if (pending[0] !== undefined) pending[0]({ kind: 'ready', edition: 'desktop', target: { label: 'late' } });
        await sleep(0);
        check('statusbar: a response that arrives after pausing is ignored', pendingCount >= 1
            && slowItem.text === '$(debug-disconnect) DSH 已关闭 · 仅终端', { pendingCount, text: slowItem.text });

        slowBar.dispose();
        slowPreference.dispose();
        terminalBar.dispose();
        terminalPreference.dispose();
        bar.dispose();
        preference.dispose();
        check('statusbar: dispose clears every polling interval', intervalHandles.every((handle) => handle.cleared === true)
            && clearedIntervals === intervalHandles.length, { clearedIntervals, intervals: intervalHandles.length });
    } finally {
        global.setInterval = originalSetInterval;
        global.clearInterval = originalClearInterval;
    }
}

async function testDiscovery() {
    const root = path.join(TEMP, 'discovery-main');
    const desktop = await startBridge({ instanceId: 'inst-desktop', edition: 'desktop' });
    const web = await startBridge({ instanceId: 'inst-web', edition: 'web' });
    try {
        writeInstance(root, recordFor(desktop));
        writeInstance(root, recordFor(web));
        writeInstance(root, recordFor(web, {
            instanceId: 'inst-dead',
            url: 'http://127.0.0.1:9',
            port: 9,
            pid: 2147483647,
        }));
        fs.writeFileSync(path.join(root, 'bridge.json'), JSON.stringify({ url: web.url, token: web.token }));

        const records = api.readDiscoveryRecords(root);
        check('discovery: reads live per-instance records only', records.length === 2
            && records.every((record) => record.schema === protocol.DISCOVERY_SCHEMA)
            && !records.some((record) => record.instanceId === 'inst-dead'), records.map((record) => record.instanceId));

        const emptyRoot = path.join(TEMP, 'discovery-empty');
        fs.mkdirSync(emptyRoot, { recursive: true });
        fs.writeFileSync(path.join(emptyRoot, 'bridge.json'), JSON.stringify({ url: web.url, token: web.token }));
        const empty = await new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: emptyRoot }).resolve();
        check('discovery: a legacy bridge.json alone is not discovered', empty.unavailable === true && empty.bridge === undefined, empty);

        const resolved = await new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: root }).resolve();
        check('discovery: DSH Desktop is preferred over DSH Web', resolved.fatal === false
            && resolved.bridge?.instanceId === 'inst-desktop'
            && resolved.bridge?.edition === 'desktop', resolved);

        const pinned = await new api.DshBridgeDirectory(makeSettings({
            getDshUrl: () => web.url,
            getDshToken: () => web.token,
        }), { discoveryRoot: root }).resolve();
        check('discovery: a configured URL pins the bridge', pinned.bridge?.instanceId === 'inst-web', pinned);

        const missingToken = await new api.DshBridgeDirectory(makeSettings({
            getDshUrl: () => 'http://127.0.0.1:1',
            getDshToken: () => '',
        }), { discoveryRoot: emptyRoot }).resolve();
        check('discovery: pinned URL without a token is a fatal configuration problem', missingToken.fatal === true && missingToken.unavailable === false, missingToken);

        // Auth and protocol failures are fatal rather than "no DSH".
        const authBridge = await startBridge({ instanceId: 'inst-auth', infoMode: 'auth' });
        const authRoot = path.join(TEMP, 'discovery-auth');
        try {
            writeInstance(authRoot, recordFor(authBridge));
            const auth = await new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: authRoot }).resolve();
            check('discovery: an auth rejection is reported as a fatal bridge problem', auth.fatal === true
                && auth.unavailable === false
                && /HTTP 401/u.test(auth.detail ?? ''), auth);
        } finally {
            await authBridge.close();
        }

        const protocolBridge = await startBridge({ instanceId: 'inst-protocol', infoMode: 'protocol' });
        const protocolRoot = path.join(TEMP, 'discovery-protocol');
        try {
            writeInstance(protocolRoot, recordFor(protocolBridge));
            const mismatch = await new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: protocolRoot }).resolve();
            check('discovery: a protocol mismatch is reported as incompatible', mismatch.fatal === true
                && /协议不兼容/u.test(mismatch.detail ?? ''), mismatch);
        } finally {
            await protocolBridge.close();
        }

        // ------------------------------------------------------ DshSink -----
        const directory = new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: root });
        const sink = new api.DshSink(directory, makeSettings(), noopLogger);
        desktop.state.pushMode = 'ok';
        desktop.state.contextMode = 'ok';
        let seenCwd;
        opened.length = 0;
        const result = await sink.deliver((cwd) => {
            seenCwd = cwd;
            return '@src/a.ts:1';
        });
        const push = desktop.state.pushes[desktop.state.pushes.length - 1];
        check('sink: delivers and reports the selected surface/session', result.ok === true
            && result.detail.includes('DSH 桌面版')
            && result.detail.includes(desktop.label), result);
        check('sink: context cwd reaches the renderer', seenCwd === desktop.state.cwd, { seenCwd });
        check('sink: push carries capability token + instance + nonce', push?.token === desktop.token
            && push?.body.instanceId === desktop.instanceId
            && push?.body.text === '@src/a.ts:1'
            && typeof push?.body.nonce === 'string'
            && push.body.nonce.length > 10, push);
        check('sink: focus is off by default', opened.length === 0, opened);

        const focusSink = new api.DshSink(directory, makeSettings({ getDshFocus: () => true }), noopLogger);
        await focusSink.deliver(() => '@src/a.ts:1');
        await sleep(10);
        check('sink: desktop focus uses dsh://open', opened.includes('dsh://open'), opened);

        desktop.state.contextMode = 'no-page';
        const noPage = await sink.deliver(() => '@x');
        check('sink: no page is an unavailable result', noPage.ok === false && noPage.unavailable === true, noPage);
        desktop.state.contextMode = 'no-writable';
        const noWritable = await sink.deliver(() => '@x');
        check('sink: no writable page is a failure, not a quiet unavailable', noWritable.ok === false && noWritable.unavailable !== true, noWritable);
        desktop.state.contextMode = 'ok';
        desktop.state.pushMode = 'no-ack';
        const noAck = await sink.deliver(() => '@x');
        check('sink: no-ack is marked uncertain', noAck.ok === false && noAck.uncertain === true, noAck);
        desktop.state.pushMode = 'no-page';
        const vanished = await sink.deliver(() => '@x');
        check('sink: a vanished target during push is unavailable', vanished.ok === false && vanished.unavailable === true, vanished);
        desktop.state.pushMode = 'auth';
        const pushAuth = await sink.deliver(() => '@x');
        check('sink: a push rejected by the bridge is a failure', pushAuth.ok === false && pushAuth.uncertain !== true, pushAuth);
        desktop.state.pushMode = 'invalid';
        const invalidPush = await sink.deliver(() => '@x');
        check('sink: an invalid push response is uncertain, never auto-retried', invalidPush.ok === false && invalidPush.uncertain === true, invalidPush);
        desktop.state.pushMode = 'ok';

        // Wrong token after discovery: info still answers, application routes do not.
        const wrongTokenDir = new api.DshBridgeDirectory(makeSettings({
            getDshUrl: () => desktop.url,
            getDshToken: () => 'wrong-token',
        }), { discoveryRoot: root });
        const wrongTokenSink = new api.DshSink(wrongTokenDir, makeSettings(), noopLogger);
        const wrongToken = await wrongTokenSink.deliver(() => '@x');
        check('sink: a bridge-token mismatch is a clear failure', wrongToken.ok === false
            && wrongToken.detail.includes('令牌不匹配'), wrongToken);

        // Status bar-facing status query.
        desktop.state.statusMode = 'ready';
        const status = await sink.status();
        check('sink: status exposes the current session', status.kind === 'ready'
            && status.target?.label === desktop.label
            && status.edition === 'desktop', status);
        desktop.state.statusMode = 'no-target';
        const noTarget = await sink.status();
        check('sink: status reports a missing input without inventing a target', noTarget.kind === 'no-target'
            && noTarget.target === undefined, noTarget);
        desktop.state.statusMode = 'ready';

        const webDir = new api.DshBridgeDirectory(makeSettings({
            getDshUrl: () => web.url,
            getDshToken: () => web.token,
        }), { discoveryRoot: root });
        const webSink = new api.DshSink(webDir, makeSettings({ getDshFocus: () => true }), noopLogger);
        opened.length = 0;
        await webSink.deliver(() => '@x');
        await sleep(10);
        check('sink: web focus uses the bridge URL, not the desktop scheme', opened.includes(web.url) && !opened.includes('dsh://open'), opened);

        // Fatal /info error reaches the status bar as a problem, not a page issue.
        const fatalRoot = path.join(TEMP, 'discovery-status-fatal');
        const fatalBridge = await startBridge({ instanceId: 'inst-fatal-status', infoMode: 'auth' });
        try {
            writeInstance(fatalRoot, recordFor(fatalBridge));
            const fatalSink = new api.DshSink(
                new api.DshBridgeDirectory(makeSettings(), { discoveryRoot: fatalRoot }),
                makeSettings(),
                noopLogger,
            );
            const fatalStatus = await fatalSink.status();
            check('sink: a fatal bridge failure is a problem status', fatalStatus.kind === 'problem'
                && /HTTP 401/u.test(fatalStatus.detail ?? ''), fatalStatus);
            const fatalDelivery = await fatalSink.deliver(() => '@x');
            check('sink: a fatal bridge failure does not masquerade as unavailable', fatalDelivery.ok === false
                && fatalDelivery.unavailable !== true, fatalDelivery);
        } finally {
            await fatalBridge.close();
        }
    } finally {
        await desktop.close();
        await web.close();
    }
}

async function main() {
    testRender();
    await testOrchestrator();
    await testTerminalSink();
    await testPreference();
    await testStatusBar();
    await testDiscovery();
    fs.rmSync(TEMP, { recursive: true, force: true });

    const failed = checks.filter((entry) => entry.ok !== true);
    console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
    process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
    console.error('[extension suite failure]', error);
    try { fs.rmSync(TEMP, { recursive: true, force: true }); } catch { /* ignore */ }
    process.exitCode = 1;
});
