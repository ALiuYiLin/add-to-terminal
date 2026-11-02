/**
 * Extension-side suite: runs the REAL compiled sink (`out/sink.js`) against two
 * fake DSH hosts (one `desktop`, one `web`) and real discovery files in a
 * throwaway temp directory. No VS Code, no DSH install, no network beyond
 * loopback.
 *
 * Covers: multi-instance discovery (dead instance filtered, legacy de-duped),
 * merged target lists with editions, explicit-target routing to the owning
 * host, remembered `{bridgeId, tabId}`, stale/vanshed targets, focus per
 * edition (`dsh://open` vs bare URL), legacy-only discovery, legacy target
 * migration.
 */
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

const checks = [];
function check(name, condition, detail) {
    checks.push({ name, ok: condition === true, detail });
    console.log(`${condition === true ? 'PASS' : 'FAIL'}  ${name}${condition === true ? '' : `  -> ${JSON.stringify(detail)}`}`);
}

// ------------------------------------------------------------ vscode stub --
const configState = { dshFocus: false, dshUrl: '', dshToken: '' };
const workspaceState = new Map();
const opened = [];
const vscodeStub = {
    workspace: {
        getConfiguration: () => ({
            get: (key, fallback) => (key in configState ? configState[key] : fallback),
        }),
    },
    Uri: { parse: (value) => ({ toString: () => value, fsPath: value }) },
    env: {
        openExternal: async (uri) => {
            opened.push(uri.toString());
            return true;
        },
    },
    window: {
        showWarningMessage: () => undefined,
        showInformationMessage: () => undefined,
        setStatusBarMessage: () => undefined,
    },
};
const extensionContext = {
    workspaceState: {
        get: (key) => workspaceState.get(key),
        update: async (key, value) => {
            if (value === undefined) workspaceState.delete(key);
            else workspaceState.set(key, value);
        },
    },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};

// --------------------------------------------------------------- temp dir --
const TEMP = path.join(os.tmpdir(), `add-to-terminal-sink-suite-${process.pid}`);
fs.rmSync(TEMP, { recursive: true, force: true });
process.env.TMP = TEMP;
process.env.TEMP = TEMP;

const sink = require(path.join(__dirname, '..', 'out', 'sink.js'));

// ----------------------------------------------------------- fake bridges --
function json(res, payload, status = 200) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
    res.end(body);
}

function makeBridge(id, edition, targets) {
    const state = { pushes: [] };
    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname.endsWith('/ping')) {
            return json(res, { ok: true, bridge: 'dsh-add-to-terminal', schema: 2, instanceId: id, edition, pluginVersion: '0.3.0' });
        }
        if (url.pathname.endsWith('/targets')) {
            return json(res, { ok: true, bridge: { instanceId: id, edition }, targets });
        }
        if (url.pathname.endsWith('/context')) {
            return json(res, { ok: true, cwd: process.cwd() });
        }
        if (url.pathname.endsWith('/push')) {
            const chunks = [];
            req.on('data', (chunk) => chunks.push(chunk));
            req.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                state.pushes.push(body);
                json(res, { ok: true, delivered: true, label: targets[0].label, tabId: body.tabId });
            });
            return undefined;
        }
        return json(res, { error: 'not-found' }, 404);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ state, server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

function writeInstance(root, payload) {
    fs.mkdirSync(path.join(root, 'instances'), { recursive: true });
    fs.writeFileSync(path.join(root, 'instances', `${payload.instanceId}.json`), JSON.stringify(payload));
}

async function main() {
    const now = Date.now();
    const deskTarget = { tabId: 'tabdesk1', label: 'dsh-info · 桌面版会话', writable: true, sessionId: 's-desk', focused: true, lastFocusAt: now, connectedAt: now };
    const webTarget = { tabId: 'tabweb01', label: 'dsh-info · 网页版会话', writable: true, sessionId: 's-web', focused: false, lastFocusAt: now - 1000, connectedAt: now };
    const desk = await makeBridge('inst-desk', 'desktop', [deskTarget]);
    const web = await makeBridge('inst-web', 'web', [webTarget]);

    const root = path.join(TEMP, 'dsh-add-to-terminal');
    const tokenDesk = 'd'.repeat(48);
    const tokenWeb = 'w'.repeat(48);
    writeInstance(root, {
        schema: 2, instanceId: 'inst-desk', edition: 'desktop', profile: 'desktop', url: desk.url, port: desk.port,
        token: tokenDesk, pid: process.pid, startedAt: now, updatedAt: now, pluginVersion: '0.3.0',
    });
    writeInstance(root, {
        schema: 2, instanceId: 'inst-web', edition: 'web', url: web.url, port: web.port,
        token: tokenWeb, pid: process.pid, startedAt: now, updatedAt: now, pluginVersion: '0.3.0',
    });
    // A 0.2.x host only wrote the legacy file; here it duplicates the web instance.
    fs.writeFileSync(path.join(root, 'bridge.json'), JSON.stringify({ url: web.url, port: web.port, token: tokenWeb }));
    // A dead instance must be filtered by the /ping probe.
    writeInstance(root, {
        schema: 2, instanceId: 'inst-dead', edition: 'web', url: 'http://127.0.0.1:9', port: 9,
        token: 'x'.repeat(48), pid: process.pid, updatedAt: now,
    });

    // -------------------------------------------------------- discovery ----
    const discovered = await sink.discoverBridges();
    check(
        'sink: both live hosts are discovered and the dead one is filtered',
        discovered.bridges.length === 2
            && discovered.bridges.some((bridge) => bridge.edition === 'desktop')
            && discovered.bridges.some((bridge) => bridge.edition === 'web')
            && !discovered.bridges.some((bridge) => bridge.id === 'inst-dead'),
        discovered
    );

    const listed = await sink.listTargets();
    check(
        'sink: targets from both hosts are merged with their edition',
        listed.targets.length === 2
            && listed.targets.find((ref) => ref.target.tabId === 'tabdesk1')?.target.edition === 'desktop'
            && listed.targets.find((ref) => ref.target.tabId === 'tabweb01')?.target.edition === 'web',
        listed.targets.map((ref) => ({ tabId: ref.target.tabId, edition: ref.target.edition, bridge: ref.bridge.id }))
    );
    check(
        'sink: the legacy file does not duplicate a discovered instance',
        new Set(listed.targets.map((ref) => ref.bridge.id)).size === 2,
        listed.bridges.map((bridge) => bridge.id)
    );

    // ----------------------------------------------------------- routing ---
    const sinkInstance = new sink.DshSink(extensionContext);
    const deskResult = await sinkInstance.send(() => '@src/a.ts:1', { target: { tabId: 'tabdesk1', bridgeId: 'inst-desk' } });
    check(
        'sink: an explicit desktop target is delivered by the desktop host',
        deskResult.ok === true && deskResult.detail.includes('DSH 桌面版')
            && desk.state.pushes.length === 1 && desk.state.pushes[0].instanceId === 'inst-desk'
            && desk.state.pushes[0].tabId === 'tabdesk1',
        { result: deskResult, pushes: desk.state.pushes }
    );
    check(
        'sink: the remembered target stores bridge + tab',
        workspaceState.get('addToTerminal.dshTarget')?.bridgeId === 'inst-desk'
            && workspaceState.get('addToTerminal.dshTarget')?.tabId === 'tabdesk1',
        workspaceState.get('addToTerminal.dshTarget')
    );

    const webResult = await sinkInstance.send(() => '@src/b.ts:2', { target: { tabId: 'tabweb01', bridgeId: 'inst-web' } });
    check(
        'sink: an explicit web target is delivered by the web host',
        webResult.ok === true && webResult.detail.includes('DSH 网页版')
            && web.state.pushes.length === 1 && web.state.pushes[0].instanceId === 'inst-web',
        { result: webResult, pushes: web.state.pushes }
    );

    const stale = await sinkInstance.send(() => '@src/c.ts:3', { target: { tabId: 'gone', bridgeId: 'inst-desk' } });
    check(
        'sink: a stale tab is reported instead of being routed elsewhere',
        stale.ok === false && stale.unavailable !== true && /已断开/.test(stale.detail) && desk.state.pushes.length === 1,
        stale
    );

    const wrongHost = await sinkInstance.send(() => '@src/d.ts:4', { target: { tabId: 'tabdesk1', bridgeId: 'inst-nope' } });
    check('sink: a vanished host is reported', wrongHost.ok === false && /实例已断开/.test(wrongHost.detail), wrongHost);

    // ------------------------------------------------------------- focus ---
    configState.dshFocus = true;
    opened.length = 0;
    await sinkInstance.send(() => '@src/e.ts:5', { target: { tabId: 'tabdesk1', bridgeId: 'inst-desk' } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    check('sink: desktop focus uses dsh://open', opened.includes('dsh://open'), opened);

    opened.length = 0;
    await sinkInstance.send(() => '@src/f.ts:6', { target: { tabId: 'tabweb01', bridgeId: 'inst-web' } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    check('sink: web focus uses the bare bridge URL', opened.includes(web.url) && !opened.includes('dsh://open'), opened);
    configState.dshFocus = false;

    // ---------------------------------------------------- legacy / state ---
    fs.rmSync(path.join(root, 'instances'), { recursive: true, force: true });
    fs.writeFileSync(path.join(root, 'bridge.json'), JSON.stringify({ url: web.url, port: web.port, token: tokenWeb }));
    const legacy = await sink.listTargets();
    check(
        'sink: a legacy bridge.json alone is still discovered',
        legacy.bridges.length === 1 && legacy.targets.length === 1 && legacy.targets[0].target.tabId === 'tabweb01',
        { bridges: legacy.bridges, targets: legacy.targets.map((ref) => ref.target.tabId) }
    );

    workspaceState.delete('addToTerminal.dshTarget');
    workspaceState.set('addToTerminal.dshTargetTabId', 'tabweb01');
    check(
        'sink: the pre-0.6 remembered tab is migrated',
        sink.readRememberedTarget(extensionContext)?.tabId === 'tabweb01',
        sink.readRememberedTarget(extensionContext)
    );

    desk.server.close();
    web.server.close();
    fs.rmSync(TEMP, { recursive: true, force: true });

    const failed = checks.filter((entry) => entry.ok !== true);
    console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
    process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
    console.error('[sink suite failure]', error);
    process.exitCode = 1;
});
