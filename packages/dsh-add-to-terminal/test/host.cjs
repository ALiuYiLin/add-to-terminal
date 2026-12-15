/**
 * Host-half suite: runs the REAL compiled plugin (lib/host.js) against a
 * throwaway node:http server and a temp discovery root.
 *
 * The fake server mirrors DSH 0.3's important admission rule: routes marked
 * `required` need the DSH credential (a Cookie), while anonymous routes do
 * not. This proves the extension-facing routes are explicitly anonymous and
 * page-facing routes remain behind DSH authentication.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const protocol = require('@add-to-terminal/protocol');

const HOST_PATH = path.join(__dirname, '..', 'lib', 'host.js');
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
const ROOT = path.join(os.tmpdir(), `dsh-add-to-terminal-host-${process.pid}-${Date.now()}`);
const PAGE_COOKIE = 'dsh-desktop-session=test';
const API = protocol.API_ROUTES;
const SESSION_CWD = process.cwd();

const checks = [];
function check(name, condition, detail) {
    checks.push({ name, ok: condition === true, detail });
    console.log(`${condition === true ? 'PASS' : 'FAIL'}  ${name}${condition === true ? '' : `  -> ${JSON.stringify(detail)}`}`);
}

function waitFor(predicate, timeoutMs, label) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
        const step = () => {
            if (predicate()) {
                resolve(true);
                return;
            }
            if (Date.now() - started > timeoutMs) {
                reject(new Error(`timeout waiting for ${label}`));
                return;
            }
            setTimeout(step, 25);
        };
        step();
    });
}

class FakePage {
    constructor(tabId) {
        this.tabId = tabId;
        this.items = [];
        this.buffer = '';
        this.closed = false;
        this.hello = false;
        this.status = 0;
    }

    connect(port) {
        return new Promise((resolve, reject) => {
            this.request = http.get(
                {
                    hostname: '127.0.0.1',
                    port,
                    path: `${API.stream}?tabId=${this.tabId}`,
                    headers: { cookie: PAGE_COOKIE },
                },
                (response) => {
                    this.status = response.statusCode;
                    if (response.statusCode !== 200) {
                        response.resume();
                        reject(new Error(`stream answered HTTP ${response.statusCode}`));
                        return;
                    }
                    response.setEncoding('utf8');
                    response.on('data', (chunk) => this.onData(chunk));
                    response.on('close', () => { this.closed = true; });
                    response.on('end', () => { this.closed = true; });
                    waitFor(() => this.hello, 2000, 'hello').then(resolve, reject);
                },
            );
            this.request.on('error', reject);
        });
    }

    onData(chunk) {
        this.buffer += chunk;
        let index = this.buffer.indexOf('\n\n');
        while (index !== -1) {
            const raw = this.buffer.slice(0, index);
            this.buffer = this.buffer.slice(index + 2);
            let event = 'message';
            let data = '';
            for (const line of raw.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (event === 'hello') this.hello = true;
            else if (event === 'item') {
                try { this.items.push(JSON.parse(data)); } catch { /* ignore malformed test traffic */ }
            }
            index = this.buffer.indexOf('\n\n');
        }
    }

    close() {
        try { this.request.destroy(); } catch { /* already gone */ }
    }
}

function createServer(serverState) {
    const routes = new Map();
    const server = http.createServer((req, res) => {
        const pathname = new URL(req.url ?? '/', 'http://x').pathname;
        const route = routes.get(pathname);
        if (route === undefined) {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<!doctype html><title>DSH</title>');
            return;
        }
        // Mirror DSH WebServer admission: `required` needs a live Peer. The
        // fake peer is established by the DSH Desktop cookie.
        if (route.auth === 'required' && req.headers.cookie !== PAGE_COOKIE) {
            res.writeHead(401, { 'content-type': 'text/plain' });
            res.end('unauthorized');
            return;
        }
        void route.handler(req, res);
    });
    const webServer = {
        port: 0,
        host: '127.0.0.1',
        protocol: 'http:',
        register(route) {
            routes.set(route.path, route);
            return () => routes.delete(route.path);
        },
    };
    return { server, routes, webServer, state: serverState };
}

async function startHost(module, options) {
    const state = { sessionQuery: options.sessionQuery };
    const fake = createServer(state);
    await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    fake.webServer.port = fake.server.address().port;
    let dispose = () => {};
    const ctx = {
        get(name) {
            if (name === 'webServer') return fake.webServer;
            if (name === 'sessionQuery') return state.sessionQuery;
            return undefined;
        },
        effect(callback) {
            dispose = callback();
            return () => {};
        },
    };
    module.apply(ctx, { edition: options.edition, discoveryRoot: options.discoveryRoot ?? ROOT });
    const request = (method, pathname, payload, requestOptions = {}) => new Promise((resolve, reject) => {
        const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload), 'utf8');
        const headers = {};
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = body.length;
        }
        if (requestOptions.token !== undefined) headers[protocol.TOKEN_HEADER] = requestOptions.token;
        if (requestOptions.origin !== undefined) headers.origin = requestOptions.origin;
        if (requestOptions.cookie === true) headers.cookie = PAGE_COOKIE;
        const req = http.request(
            { hostname: '127.0.0.1', port: fake.webServer.port, path: pathname, method, headers },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json;
                    try { json = JSON.parse(text); } catch { json = undefined; }
                    resolve({ status: res.statusCode, json, text, type: res.headers['content-type'] });
                });
            },
        );
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
    return {
        ...fake,
        state,
        ctx,
        api: request,
        dispose: () => dispose(),
        close: async () => {
            try { dispose(); } catch { /* ignore */ }
            await new Promise((resolve) => fake.server.close(resolve));
        },
    };
}

async function main() {
    fs.rmSync(ROOT, { recursive: true, force: true });
    const module = await import(pathToFileURL(HOST_PATH).href);
    check('host: exports name + apply', module.name === 'dsh-add-to-terminal' && typeof module.apply === 'function', { name: module.name });

    const host = await startHost(module, { edition: 'web' });
    let page;
    let reloaded;
    let instanceId;

    try {
        // ------------------------------------------------ route admission ---
        check('host: /info declares DSH-level anonymous', host.routes.get(API.info)?.auth === 'anonymous', host.routes.get(API.info)?.auth);
        check('host: /status is anonymous at DSH layer + bridge token gated', host.routes.get(API.status)?.auth === 'anonymous', host.routes.get(API.status)?.auth);
        check('host: /context is anonymous at DSH layer + bridge token gated', host.routes.get(API.context)?.auth === 'anonymous', host.routes.get(API.context)?.auth);
        check('host: /push is anonymous at DSH layer + bridge token gated', host.routes.get(API.push)?.auth === 'anonymous', host.routes.get(API.push)?.auth);
        check('host: /stream requires DSH authentication', host.routes.get(API.stream)?.auth === 'required', host.routes.get(API.stream)?.auth);
        check('host: /present requires DSH authentication', host.routes.get(API.present)?.auth === 'required', host.routes.get(API.present)?.auth);
        check('host: /ack requires DSH authentication', host.routes.get(API.ack)?.auth === 'required', host.routes.get(API.ack)?.auth);

        // ------------------------------------------------------- /info ------
        const info = await host.api('GET', API.info);
        check('host: /info answers 200 without a DSH cookie', info.status === 200 && info.json?.ok === true, { status: info.status, json: info.json });
        check('host: /info identifies bridge/protocol/plugin', info.json?.bridge === protocol.BRIDGE_NAME
            && info.json?.protocol === protocol.PROTOCOL_VERSION
            && info.json?.schema === protocol.DISCOVERY_SCHEMA
            && info.json?.pluginVersion === PACKAGE_VERSION, info.json);
        instanceId = info.json?.instanceId;

        // ---------------------------------------------------- discovery ------
        const recordFile = path.join(ROOT, 'instances', `${instanceId}.json`);
        const record = protocol.parseDiscovery(JSON.parse(fs.readFileSync(recordFile, 'utf8')));
        check('host: per-instance discovery is schema 3', record !== undefined && record.schema === 3 && record.protocol === protocol.PROTOCOL_VERSION, fs.readFileSync(recordFile, 'utf8'));
        check('host: discovery carries url/port/host edition/token', record?.port === host.webServer.port
            && record?.url === `http://127.0.0.1:${host.webServer.port}`
            && record?.edition === 'web'
            && typeof record?.token === 'string'
            && record.token.length > 20, record);
        check('host: no legacy bridge.json is written', fs.existsSync(path.join(ROOT, 'bridge.json')) === false, ROOT);
        const token = record.token;

        // ------------------------------------------------- auth / origin ----
        check('host: status without token is 401', (await host.api('GET', API.status)).status === 401);
        check('host: status with a wrong token is 401', (await host.api('GET', API.status, undefined, { token: 'x'.repeat(token.length) })).status === 401);
        check('host: an extension endpoint rejects any browser Origin', (await host.api('GET', API.status, undefined, { token, origin: 'http://evil.example' })).status === 401);
        const crossOrigin = await host.api('POST', API.present, { tabId: 'nope', writable: true }, { origin: 'http://evil.example', cookie: true });
        check('host: a page endpoint rejects a cross-origin request', crossOrigin.status === 403, crossOrigin.status);
        check('host: a required page endpoint rejects a request without DSH auth', (await host.api('POST', API.present, { tabId: 'nope', writable: true })).status === 401);

        // -------------------------------------------------- page lifecycle --
        page = new FakePage('tab-one');
        await page.connect(host.webServer.port);
        check('host: SSE stream sends hello', page.hello === true && page.status === 200, { hello: page.hello, status: page.status });
        await host.api('POST', API.present, {
            tabId: 'tab-one',
            label: 'docs.10coding-demos · 线性代数讲义',
            writable: true,
            sessionId: 'session-1',
            focused: true,
        }, { cookie: true });
        let status = await host.api('GET', API.status, undefined, { token });
        check('host: status lists the active writable session', status.json?.target?.label === 'docs.10coding-demos · 线性代数讲义'
            && status.json?.target?.writable === true
            && status.json?.pageCount === 1, status.json);

        await host.api('POST', API.present, {
            tabId: 'tab-one',
            revision: 200,
            writable: true,
            label: 'docs.10coding-demos · 线性代数讲义',
            focused: true,
        }, { cookie: true });
        await host.api('POST', API.present, {
            tabId: 'tab-one',
            revision: 100,
            writable: false,
            label: 'stale report',
        }, { cookie: true });
        status = await host.api('GET', API.status, undefined, { token });
        check('host: an older present revision cannot overwrite newer writable state', status.json?.target?.label === 'docs.10coding-demos · 线性代数讲义'
            && status.json?.target?.writable === true, status.json);

        // ---------------------------------------------------- context -------
        host.state.sessionQuery = { async filterSessions() { return [{ header: { cwd: SESSION_CWD } }]; } };
        const context = await host.api('GET', API.context, undefined, { token });
        check('host: context reads the selected session cwd', context.json?.ok === true
            && context.json?.cwd === SESSION_CWD
            && context.json?.target?.label === 'docs.10coding-demos · 线性代数讲义', context.json);
        host.state.sessionQuery = undefined;
        const noQuery = await host.api('GET', API.context, undefined, { token });
        check('host: context degrades to cwd:null without sessionQuery', noQuery.status === 200 && noQuery.json?.cwd === null, noQuery.json);

        // ------------------------------------------------------- push -------
        const pushPromise = host.api('POST', API.push, {
            instanceId,
            nonce: 'n1',
            text: '@src/standalone.ts:1-2',
        }, { token });
        await waitFor(() => page.items.length === 1, 3000, 'the pushed item');
        check('host: push reaches the page with text and nonce', page.items[0]?.text === '@src/standalone.ts:1-2' && page.items[0]?.nonce === 'n1', page.items);
        await host.api('POST', API.ack, { nonce: 'n1', ok: true }, { cookie: true });
        const pushed = await pushPromise;
        check('host: ack turns push into delivered', pushed.json?.ok === true && pushed.json?.delivered === true && pushed.json?.label === 'docs.10coding-demos · 线性代数讲义', pushed.json);

        const wrongInstance = await host.api('POST', API.push, { instanceId: 'another-instance', nonce: 'n6', text: '@x.ts:4' }, { token });
        check('host: wrong instance is refused without touching the page', wrongInstance.json?.reason === 'wrong-instance' && page.items.length === 1, wrongInstance.json);

        const tooLong = await host.api('POST', API.push, { instanceId, nonce: 'n7', text: 'x'.repeat(protocol.MAX_TEXT_CHARS + 1) }, { token });
        check('host: overlong text is refused with 413', tooLong.status === 413, tooLong.status);

        // ------------------------------------------ selection by focus -----
        const pageTwo = new FakePage('tab-two');
        await pageTwo.connect(host.webServer.port);
        await host.api('POST', API.present, { tabId: 'tab-two', label: 'other · session', writable: true, sessionId: 'session-2', focused: false }, { cookie: true });
        status = await host.api('GET', API.status, undefined, { token });
        check('host: without focus change the first page remains active', status.json?.target?.tabId === 'tab-one', status.json?.target);
        await host.api('POST', API.present, { tabId: 'tab-two', focused: true }, { cookie: true });
        status = await host.api('GET', API.status, undefined, { token });
        check('host: the most recently focused writable page wins', status.json?.target?.tabId === 'tab-two', status.json?.target);
        pageTwo.close();
        for (let attempt = 0; attempt < 40; attempt += 1) {
            status = await host.api('GET', API.status, undefined, { token });
            if (status.json?.pageCount === 1) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        check('host: closing a page frees its connection', status.json?.pageCount === 1, status.json);

        // Keep tab-one active for the remaining checks.
        await host.api('POST', API.present, { tabId: 'tab-one', label: 'docs.10coding-demos · 线性代数讲义', writable: true, focused: true }, { cookie: true });

        // ------------------------------------------------- refusal paths ----
        await host.api('POST', API.present, { tabId: 'tab-one', writable: false }, { cookie: true });
        const noWritable = await host.api('POST', API.push, { instanceId, nonce: 'n2', text: '@x.ts:1' }, { token });
        check('host: no writable page -> no-writable-page', noWritable.json?.reason === 'no-writable-page' && page.items.length === 1, noWritable.json);
        const unknownTab = await host.api('POST', API.present, { tabId: 'missing', writable: true }, { cookie: true });
        check('host: present for an unknown tab is 404', unknownTab.status === 404 && unknownTab.json?.error === 'unknown-tab', unknownTab.json);

        // ----------------------------------------------------- no-ack -------
        await host.api('POST', API.present, { tabId: 'tab-one', writable: true }, { cookie: true });
        const noAckStarted = Date.now();
        const noAck = await host.api('POST', API.push, { instanceId, nonce: 'n5', text: '@noack.ts:1' }, { token });
        const noAckWaited = Date.now() - noAckStarted;
        check('host: a silent page ends as no-ack after the timeout', noAck.json?.reason === 'no-ack' && noAckWaited >= 2200, { json: noAck.json, waited: noAckWaited });

        // --------------------------------------------------- reconnect ------
        reloaded = new FakePage('tab-one');
        await reloaded.connect(host.webServer.port);
        await waitFor(() => page.closed === true, 2000, 'the stale socket to retire').catch(() => undefined);
        status = await host.api('GET', API.status, undefined, { token });
        check('host: reconnect retires the stale socket', page.closed === true, page.closed);
        check('host: reconnect keeps one connection for the tab', status.json?.pageCount === 1, status.json);

        // ------------------------------------------- second instance --------
        const second = await startHost(module, { edition: 'desktop', discoveryRoot: ROOT });
        try {
            const secondInfo = await second.api('GET', API.info);
            const secondFile = path.join(ROOT, 'instances', `${secondInfo.json?.instanceId}.json`);
            check('host: second instance publishes its own file and edition', secondInfo.json?.instanceId !== instanceId
                && secondInfo.json?.edition === 'desktop'
                && fs.existsSync(secondFile), { second: secondInfo.json, file: secondFile });
            second.dispose();
            await new Promise((resolve) => setTimeout(resolve, 40));
            check('host: disposing one instance removes only its own file', fs.existsSync(secondFile) === false && fs.existsSync(recordFile) === true, {
                second: fs.existsSync(secondFile),
                first: fs.existsSync(recordFile),
            });
        } finally {
            await second.close();
        }
    } finally {
        if (reloaded !== undefined) reloaded.close();
        if (page !== undefined) page.close();
        await host.close();
    }

    check('host: dispose removes its discovery file', fs.existsSync(path.join(ROOT, 'instances', `${instanceId}.json`)) === false, instanceId);
    fs.rmSync(ROOT, { recursive: true, force: true });

    const failed = checks.filter((entry) => entry.ok !== true);
    console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
    process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
    console.error('[suite failure]', error);
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
    process.exitCode = 1;
});
