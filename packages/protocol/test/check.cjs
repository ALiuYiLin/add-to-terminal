const assert = require('node:assert/strict');
const protocol = require('../dist/index.cjs');

const discovery = {
    schema: protocol.DISCOVERY_SCHEMA,
    protocol: protocol.PROTOCOL_VERSION,
    instanceId: 'instance-1',
    edition: 'desktop',
    url: 'http://127.0.0.1:3000',
    port: 3000,
    host: '127.0.0.1',
    token: 'token-1',
    route: protocol.BRIDGE_ROUTE,
    pid: 1234,
    startedAt: 1,
    updatedAt: 2,
    pluginVersion: '0.4.0',
};

assert.deepEqual(protocol.parseDiscovery(discovery), discovery);
assert.equal(protocol.parseDiscovery({ ...discovery, schema: 2 }), undefined);
assert.equal(protocol.parseDiscovery({ ...discovery, protocol: 0 }), undefined);
assert.equal(protocol.parseDiscovery({ ...discovery, url: '' }), undefined);

assert.equal(protocol.isProtocolCompatible(protocol.PROTOCOL_VERSION), true);
assert.equal(protocol.isProtocolCompatible(protocol.PROTOCOL_VERSION + 1), false);

const info = {
    ok: true,
    bridge: protocol.BRIDGE_NAME,
    protocol: protocol.PROTOCOL_VERSION,
    schema: protocol.DISCOVERY_SCHEMA,
    instanceId: 'instance-1',
    edition: 'desktop',
    pluginVersion: '0.4.0',
    route: protocol.BRIDGE_ROUTE,
    time: 3,
};
assert.equal(protocol.isInfoResponse(info), true);
assert.equal(protocol.isInfoResponse({ ...info, bridge: 'other' }), false);

const present = protocol.parsePresentRequest({
    tabId: 'tab-1',
    revision: 1700000000000,
    writable: true,
    edition: 'desktop',
    client: 'v1',
    stage: 'seated',
    note: 'ok',
    focused: true,
});
assert.deepEqual(present, {
    tabId: 'tab-1',
    revision: 1700000000000,
    writable: true,
    edition: 'desktop',
    client: 'v1',
    stage: 'seated',
    note: 'ok',
    focused: true,
});
assert.equal(protocol.parsePresentRequest({ writable: true }), undefined);
assert.equal(protocol.parsePresentRequest({ tabId: 'tab-1', revision: -1 }).revision, undefined);
assert.equal(protocol.parsePresentRequest({ tabId: 'tab-1', revision: 1.5 }).revision, undefined);

assert.deepEqual(protocol.parseAckRequest({ nonce: 'n1', ok: true }), { nonce: 'n1', ok: true });
assert.equal(protocol.parseAckRequest({ nonce: 'n1' }), undefined);

assert.deepEqual(protocol.parsePushRequest({ nonce: 'n1', text: 'hello', instanceId: 'instance-1' }), {
    nonce: 'n1',
    text: 'hello',
    instanceId: 'instance-1',
});
assert.equal(protocol.parsePushRequest({ nonce: 'n1' }), undefined);

const target = {
    tabId: 'tab-1',
    label: 'workspace · session',
    writable: true,
    sessionId: 'session-1',
    edition: 'desktop',
    client: 'v1',
    stage: 'seated',
    note: null,
    focused: true,
    connectedAt: 1,
    lastFocusAt: 2,
};
assert.equal(protocol.isStatusResponse({ ok: true, protocol: 1, instanceId: 'instance-1', target, pageCount: 1 }), true);
assert.equal(protocol.isContextResponse({ ok: true, protocol: 1, instanceId: 'instance-1', target, cwd: 'D:/repo' }), true);
assert.equal(protocol.isPushResponse({
    ok: true, protocol: 1, delivered: true, nonce: 'n1', instanceId: 'instance-1', tabId: 'tab-1', label: 'workspace · session', sessionId: 'session-1',
}), true);
assert.equal(protocol.isPushResponse({ ok: false, protocol: 1, delivered: false, reason: 'no-page', instanceId: 'instance-1' }), true);
assert.equal(protocol.isPushResponse({ ok: false, protocol: 1, delivered: false, reason: 'bogus', instanceId: 'instance-1' }), false);

assert.deepEqual(protocol.parseStreamItem({ nonce: 'n1', text: 'x', ts: 1 }), { nonce: 'n1', text: 'x', ts: 1 });
assert.equal(protocol.parseStreamItem({ nonce: 'n1', text: 'x' }), undefined);
assert.equal(protocol.parseStreamHello({ tabId: 't', route: '/r', instanceId: 'i', edition: 'desktop', protocol: 1 })?.edition, 'desktop');

console.log('protocol: contract checks passed');
