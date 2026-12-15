// src/host/index.ts
import crypto3 from "node:crypto";

// ../protocol/dist/index.mjs
var BRIDGE_NAME = "dsh-add-to-terminal";
var PROTOCOL_VERSION = 1;
var DISCOVERY_SCHEMA = 3;
var BRIDGE_ROUTE = "/dsh-add-to-terminal";
var API_PREFIX = `${BRIDGE_ROUTE}/v1`;
var TOKEN_HEADER = "x-dsh-bridge-token";
var MAX_BODY_BYTES = 64 * 1024;
var MAX_TEXT_CHARS = 2e4;
var ACK_TIMEOUT_MS = 2500;
var SSE_PING_MS = 25e3;
var DISCOVERY_REFRESH_MS = 3e4;
var STALE_INSTANCE_MS = 7 * 24 * 60 * 60 * 1e3;
var MAX_TAB_ID_CHARS = 64;
var MAX_LABEL_CHARS = 160;
var MAX_CLIENT_CHARS = 40;
var MAX_STAGE_CHARS = 40;
var MAX_NOTE_CHARS = 280;
var MAX_NONCE_CHARS = 80;
var API_ROUTES = {
  info: `${API_PREFIX}/info`,
  status: `${API_PREFIX}/status`,
  context: `${API_PREFIX}/context`,
  push: `${API_PREFIX}/push`,
  stream: `${API_PREFIX}/stream`,
  present: `${API_PREFIX}/present`,
  ack: `${API_PREFIX}/ack`
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
function isDshEdition(value) {
  return value === "desktop" || value === "web" || value === "cli" || value === "unknown";
}
function isBridgeReason(value) {
  return value === "no-page" || value === "no-writable-page" || value === "not-writable" || value === "no-ack" || value === "insert-failed" || value === "no-composer" || value === "wrong-instance" || value === "text-too-long" || value === "invalid-request" || value === "disposed" || value === "unknown";
}
function isOptionalString(value) {
  return value === void 0 || typeof value === "string";
}
function parsePresentRequest(raw) {
  if (!isRecord(raw) || !isNonEmptyString(raw.tabId)) return void 0;
  const tabId = raw.tabId.slice(0, MAX_TAB_ID_CHARS);
  const request = { tabId };
  if (typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0) {
    request.revision = raw.revision;
  }
  if (typeof raw.label === "string" && raw.label.trim() !== "") request.label = raw.label.trim().slice(0, MAX_LABEL_CHARS);
  if (typeof raw.writable === "boolean") request.writable = raw.writable;
  if (raw.sessionId === null || typeof raw.sessionId === "string") request.sessionId = raw.sessionId;
  if (isDshEdition(raw.edition)) request.edition = raw.edition;
  if (raw.client === null) request.client = null;
  else if (typeof raw.client === "string") request.client = raw.client.slice(0, MAX_CLIENT_CHARS);
  if (raw.stage === null) request.stage = null;
  else if (typeof raw.stage === "string") request.stage = raw.stage.slice(0, MAX_STAGE_CHARS);
  if (raw.note === null) request.note = null;
  else if (typeof raw.note === "string") request.note = raw.note.slice(0, MAX_NOTE_CHARS);
  if (typeof raw.focused === "boolean") request.focused = raw.focused;
  return request;
}
function parseAckRequest(raw) {
  if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.ok !== "boolean") return void 0;
  const request = { nonce: raw.nonce.slice(0, MAX_NONCE_CHARS), ok: raw.ok };
  if (typeof raw.reason === "string" && raw.reason !== "") request.reason = raw.reason.slice(0, 120);
  return request;
}
function parsePushRequest(raw) {
  if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.text !== "string") return void 0;
  if (!isOptionalString(raw.instanceId)) return void 0;
  return {
    ...typeof raw.instanceId === "string" && raw.instanceId !== "" ? { instanceId: raw.instanceId.slice(0, MAX_TAB_ID_CHARS) } : {},
    nonce: raw.nonce.slice(0, MAX_NONCE_CHARS),
    text: raw.text
  };
}

// src/host/deliveryService.ts
var DeliveryService = class {
  constructor(registry, instanceId, sessionQuery) {
    this.registry = registry;
    this.instanceId = instanceId;
    this.sessionQuery = sessionQuery;
  }
  registry;
  instanceId;
  sessionQuery;
  pendingAcks = /* @__PURE__ */ new Map();
  status() {
    const active = this.registry.activeWritable();
    return {
      ok: true,
      protocol: PROTOCOL_VERSION,
      instanceId: this.instanceId,
      target: active === void 0 ? null : this.registry.summary(active),
      pageCount: this.registry.liveCount()
    };
  }
  async context() {
    const chosen = this.registry.pickTarget();
    if ("error" in chosen) {
      return {
        ok: false,
        protocol: PROTOCOL_VERSION,
        instanceId: this.instanceId,
        reason: chosen.error
      };
    }
    const conn = chosen.conn;
    let cwd = null;
    const query = this.sessionQuery();
    if (conn.sessionId !== null && query !== void 0) {
      try {
        const records = await query.filterSessions([{ kind: "id", values: [conn.sessionId] }]);
        const header = records[0]?.header;
        if (header !== void 0 && typeof header.cwd === "string") cwd = header.cwd;
      } catch {
        cwd = null;
      }
    }
    return {
      ok: true,
      protocol: PROTOCOL_VERSION,
      instanceId: this.instanceId,
      target: this.registry.summary(conn),
      cwd
    };
  }
  async push(request) {
    if (request.instanceId !== void 0 && request.instanceId !== "" && request.instanceId !== this.instanceId) {
      return {
        ok: false,
        protocol: PROTOCOL_VERSION,
        delivered: false,
        reason: "wrong-instance",
        instanceId: this.instanceId
      };
    }
    const chosen = this.registry.pickTarget();
    if ("error" in chosen) {
      return {
        ok: false,
        protocol: PROTOCOL_VERSION,
        delivered: false,
        reason: chosen.error,
        instanceId: this.instanceId
      };
    }
    const conn = chosen.conn;
    if (!conn.writable) {
      return {
        ok: false,
        protocol: PROTOCOL_VERSION,
        delivered: false,
        reason: "not-writable",
        instanceId: this.instanceId,
        tabId: conn.tabId,
        label: conn.label
      };
    }
    const outcome = await this.pushToPage(conn, request.nonce, request.text);
    if (outcome.ok) {
      return {
        ok: true,
        protocol: PROTOCOL_VERSION,
        delivered: true,
        nonce: request.nonce,
        instanceId: this.instanceId,
        tabId: conn.tabId,
        label: conn.label,
        sessionId: conn.sessionId
      };
    }
    return {
      ok: false,
      protocol: PROTOCOL_VERSION,
      delivered: false,
      reason: outcome.reason ?? "unknown",
      instanceId: this.instanceId,
      tabId: conn.tabId,
      label: conn.label
    };
  }
  pushToPage(conn, nonce, text) {
    return new Promise((resolve) => {
      let timer;
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        this.pendingAcks.delete(nonce);
        if (timer !== void 0) clearTimeout(timer);
        resolve(outcome);
      };
      timer = setTimeout(() => finish({ ok: false, delivered: false, reason: "no-ack" }), ACK_TIMEOUT_MS);
      this.pendingAcks.set(nonce, { finish, tabId: conn.tabId });
      try {
        conn.res.write(`event: item
data: ${JSON.stringify({ nonce, text, ts: Date.now() })}

`);
      } catch {
        finish({ ok: false, delivered: false, reason: "no-page" });
      }
    });
  }
  ack(request) {
    const pending = this.pendingAcks.get(request.nonce);
    if (pending === void 0) return;
    if (request.ok) {
      pending.finish({ ok: true, delivered: true });
      return;
    }
    const reason = request.reason !== void 0 && isBridgeReason(request.reason) ? request.reason : "insert-failed";
    pending.finish({ ok: false, delivered: false, reason });
  }
  dispose() {
    for (const pending of this.pendingAcks.values()) {
      pending.finish({ ok: false, delivered: false, reason: "disposed" });
    }
    this.pendingAcks.clear();
  }
};

// src/host/http.ts
import crypto from "node:crypto";
function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  try {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.length),
      "Cache-Control": "no-store"
    });
    res.end(body);
  } catch {
  }
}
function sendError(res, status, error, instanceId) {
  sendJson(res, status, {
    ok: false,
    protocol: PROTOCOL_VERSION,
    error,
    ...instanceId === void 0 ? {} : { instanceId }
  });
}
function methodIs(req, method) {
  return req.method === method;
}
function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => finish({ ok: false, status: 400, error: "bad-body" }));
    req.on("end", () => {
      if (tooLarge) {
        finish({ ok: false, status: 413, error: "body-too-large" });
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") {
        finish({ ok: true, body: {} });
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, error: "bad-body" });
          return;
        }
        finish({ ok: true, body: parsed });
      } catch {
        finish({ ok: false, status: 400, error: "bad-body" });
      }
    });
  });
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (origin === void 0 || origin === "") return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
function fromExtension(req, token) {
  if (req.headers.origin !== void 0) return false;
  const presented = req.headers[TOKEN_HEADER];
  if (typeof presented !== "string" || presented.length !== token.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(presented, "utf8"), Buffer.from(token, "utf8"));
  } catch {
    return false;
  }
}
function queryOf(req) {
  return new URL(req.url ?? "/", "http://localhost").searchParams;
}
function route(handler) {
  return (req, res) => {
    void Promise.resolve().then(() => handler(req, res)).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, 400, { ok: false, protocol: PROTOCOL_VERSION, error: message });
      else {
        try {
          res.end();
        } catch {
        }
      }
    });
  };
}
function createRoutes(deps) {
  const instanceId = () => deps.identity().instanceId;
  const handleInfo = (req, res) => {
    if (!methodIs(req, "GET")) return sendError(res, 405, "method-not-allowed");
    if (!sameOrigin(req)) return sendError(res, 403, "cross-origin");
    sendJson(res, 200, deps.identity());
  };
  const handleStatus = (req, res) => {
    if (!methodIs(req, "GET")) return sendError(res, 405, "method-not-allowed");
    if (!fromExtension(req, deps.token)) return sendError(res, 401, "unauthorized", instanceId());
    sendJson(res, 200, deps.delivery.status());
  };
  const handleContext = async (req, res) => {
    if (!methodIs(req, "GET")) return sendError(res, 405, "method-not-allowed");
    if (!fromExtension(req, deps.token)) return sendError(res, 401, "unauthorized", instanceId());
    sendJson(res, 200, await deps.delivery.context());
  };
  const handlePush = async (req, res) => {
    if (!methodIs(req, "POST")) return sendError(res, 405, "method-not-allowed");
    if (!fromExtension(req, deps.token)) return sendError(res, 401, "unauthorized", instanceId());
    const body = await readJsonBody(req);
    if (!body.ok) return sendError(res, body.status, body.error, instanceId());
    const request = parsePushRequest(body.body);
    if (request === void 0) return sendError(res, 400, "bad-request", instanceId());
    if (request.text.trim() === "") return sendError(res, 400, "empty-text", instanceId());
    if (request.text.length > MAX_TEXT_CHARS) return sendError(res, 413, "text-too-long", instanceId());
    sendJson(res, 200, await deps.delivery.push(request));
  };
  const handleStream = (req, res) => {
    if (!methodIs(req, "GET")) return sendError(res, 405, "method-not-allowed");
    if (!sameOrigin(req)) return sendError(res, 403, "cross-origin");
    const tabId = (queryOf(req).get("tabId") ?? "").slice(0, MAX_TAB_ID_CHARS);
    if (tabId === "") return sendError(res, 400, "tabId-required", instanceId());
    try {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });
      if (typeof res.flushHeaders === "function") res.flushHeaders();
      if (typeof req.socket?.setTimeout === "function") req.socket.setTimeout(0);
    } catch {
      try {
        res.end();
      } catch {
      }
      return;
    }
    const conn = deps.registry.connect(tabId, req, res);
    deps.ensureDiscovery();
    try {
      res.write(`event: hello
data: ${JSON.stringify({
        tabId,
        route: BRIDGE_ROUTE,
        instanceId: instanceId(),
        edition: conn.edition,
        protocol: PROTOCOL_VERSION
      })}

`);
    } catch {
      deps.registry.drop(conn);
    }
  };
  const handlePresent = async (req, res) => {
    if (!methodIs(req, "POST")) return sendError(res, 405, "method-not-allowed");
    if (!sameOrigin(req)) return sendError(res, 403, "cross-origin");
    const body = await readJsonBody(req);
    if (!body.ok) return sendError(res, body.status, body.error, instanceId());
    const request = parsePresentRequest(body.body);
    if (request === void 0) return sendError(res, 400, "bad-request", instanceId());
    if (deps.registry.present(request) === void 0) return sendError(res, 404, "unknown-tab", instanceId());
    sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
  };
  const handleAck = async (req, res) => {
    if (!methodIs(req, "POST")) return sendError(res, 405, "method-not-allowed");
    if (!sameOrigin(req)) return sendError(res, 403, "cross-origin");
    const body = await readJsonBody(req);
    if (!body.ok) return sendError(res, body.status, body.error, instanceId());
    const request = parseAckRequest(body.body);
    if (request === void 0) return sendError(res, 400, "bad-request", instanceId());
    deps.delivery.ack(request);
    sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
  };
  return [
    { kind: "exact", path: API_ROUTES.info, auth: "anonymous", handler: route(handleInfo) },
    { kind: "exact", path: API_ROUTES.status, auth: "anonymous", handler: route(handleStatus) },
    { kind: "exact", path: API_ROUTES.context, auth: "anonymous", handler: route(handleContext) },
    { kind: "exact", path: API_ROUTES.push, auth: "anonymous", handler: route(handlePush) },
    { kind: "exact", path: API_ROUTES.stream, auth: "required", handler: route(handleStream) },
    { kind: "exact", path: API_ROUTES.present, auth: "required", handler: route(handlePresent) },
    { kind: "exact", path: API_ROUTES.ack, auth: "required", handler: route(handleAck) }
  ];
}

// src/host/discovery.ts
import crypto2 from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function urlHost(host) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}
function writeJsonAtomic(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${crypto2.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}
`, { encoding: "utf8", mode: 384 });
    fs.renameSync(temporary, file);
    try {
      fs.chmodSync(file, 384);
    } catch {
    }
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
    }
    throw error;
  }
}
function defaultDiscoveryRoot() {
  return path.join(os.tmpdir(), "dsh-add-to-terminal");
}
var DiscoveryStore = class {
  constructor(root, instanceId) {
    this.instanceId = instanceId;
    this.root = root;
    this.instancesDirectory = path.join(root, "instances");
    this.file = path.join(this.instancesDirectory, `${instanceId}.json`);
  }
  instanceId;
  root;
  instancesDirectory;
  file;
  buildPayload(identity, token, startedAt, webServer) {
    const port = Number(webServer.port ?? 0);
    const protocol = webServer.protocol === "https:" ? "https:" : "http:";
    const host = webServer.host === "0.0.0.0" ? "127.0.0.1" : webServer.host ?? "127.0.0.1";
    return {
      schema: DISCOVERY_SCHEMA,
      protocol: identity.protocol,
      instanceId: this.instanceId,
      edition: identity.edition,
      ...identity.profile === void 0 ? {} : { profile: identity.profile },
      ...identity.label === void 0 ? {} : { label: identity.label },
      url: `${protocol}//${urlHost(host)}:${port}`,
      port,
      host,
      token,
      route: BRIDGE_ROUTE,
      pid: process.pid,
      startedAt,
      updatedAt: Date.now(),
      pluginVersion: identity.pluginVersion
    };
  }
  publish(identity, token, startedAt, webServer) {
    const payload = this.buildPayload(identity, token, startedAt, webServer);
    writeJsonAtomic(this.file, payload);
  }
  /** Remove a crashed instance's file once its pid is gone and it is stale. */
  prune() {
    let names;
    try {
      names = fs.readdirSync(this.instancesDirectory).filter((name2) => name2.endsWith(".json"));
    } catch {
      return;
    }
    for (const name2 of names) {
      const file = path.join(this.instancesDirectory, name2);
      if (file === this.file) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        const pid = Number(parsed.pid);
        const updatedAt = Number(parsed.updatedAt);
        if (isPidAlive(pid)) continue;
        if (Number.isFinite(updatedAt) && Date.now() - updatedAt < STALE_INSTANCE_MS) continue;
        fs.rmSync(file, { force: true });
      } catch {
      }
    }
  }
  remove() {
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
    }
  }
};

// src/host/identity.ts
import * as path2 from "node:path";
function detectEdition(config) {
  if (config?.edition !== void 0) return config.edition;
  const fromEnv = process.env.DSH_ADD_TO_TERMINAL_EDITION;
  if (fromEnv === "desktop" || fromEnv === "web" || fromEnv === "cli" || fromEnv === "unknown") return fromEnv;
  const entry = process.argv[1] ?? "";
  if (/[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/u.test(entry)) return "desktop";
  if (typeof process.send === "function" && process.connected === true) return "desktop";
  return "web";
}
function detectProfile() {
  try {
    const cwd = process.cwd();
    return path2.basename(path2.dirname(cwd)) === "profiles" ? path2.basename(cwd) : void 0;
  } catch {
    return void 0;
  }
}
function createIdentity(input) {
  return {
    bridge: BRIDGE_NAME,
    protocol: PROTOCOL_VERSION,
    schema: DISCOVERY_SCHEMA,
    instanceId: input.instanceId,
    edition: input.edition,
    ...input.profile === void 0 ? {} : { profile: input.profile },
    ...input.label === void 0 || input.label === "" ? {} : { label: input.label },
    pluginVersion: "0.4.0",
    route: BRIDGE_ROUTE,
    time: Date.now()
  };
}
function infoResponse(identity) {
  return { ...identity, ok: true, time: Date.now() };
}

// src/host/pageRegistry.ts
function sortByFocus(a, b) {
  return b.lastFocusAt - a.lastFocusAt || b.connectedAt - a.connectedAt;
}
var PageRegistry = class {
  constructor(hostEdition) {
    this.hostEdition = hostEdition;
  }
  hostEdition;
  connections = /* @__PURE__ */ new Map();
  /** Add a new stream; a reload with the same tabId retires the stale socket. */
  connect(tabId, req, res, now = Date.now()) {
    const previous = this.connections.get(tabId);
    if (previous !== void 0 && previous.res !== res) {
      previous.closed = true;
      this.connections.delete(tabId);
      try {
        previous.res.end();
      } catch {
      }
    }
    const conn = {
      tabId,
      res,
      label: "DSH \u9875\u9762",
      writable: false,
      sessionId: null,
      edition: this.hostEdition,
      client: null,
      stage: null,
      note: null,
      focused: false,
      connectedAt: now,
      lastFocusAt: 0,
      presentRevision: 0,
      closed: false
    };
    this.connections.set(tabId, conn);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      conn.closed = true;
      if (this.connections.get(tabId) === conn) this.connections.delete(tabId);
      try {
        res.end();
      } catch {
      }
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
    return conn;
  }
  drop(conn) {
    conn.closed = true;
    if (this.connections.get(conn.tabId) === conn) this.connections.delete(conn.tabId);
    try {
      conn.res.end();
    } catch {
    }
  }
  liveConnections() {
    const result = [];
    for (const conn of this.connections.values()) {
      if (!conn.closed) result.push(conn);
    }
    return result;
  }
  liveCount() {
    return this.liveConnections().length;
  }
  find(tabId) {
    const conn = this.connections.get(tabId);
    return conn === void 0 || conn.closed ? void 0 : conn;
  }
  /** Apply a page's self-reported state. */
  present(request) {
    const conn = this.find(request.tabId);
    if (conn === void 0) return void 0;
    if (request.revision !== void 0) {
      if (request.revision < conn.presentRevision) return conn;
      conn.presentRevision = request.revision;
    }
    if (request.label !== void 0) conn.label = request.label;
    if (request.writable !== void 0) conn.writable = request.writable;
    if (request.sessionId !== void 0) conn.sessionId = request.sessionId;
    if (request.edition !== void 0) conn.edition = request.edition;
    if (request.client !== void 0) conn.client = request.client;
    if (request.stage !== void 0) conn.stage = request.stage;
    if (request.note !== void 0) conn.note = request.note;
    if (request.focused !== void 0) {
      conn.focused = request.focused;
      if (request.focused) conn.lastFocusAt = Date.now();
    }
    return conn;
  }
  /** The only writable page, or the most recently focused one when several exist. */
  activeWritable() {
    const writable = this.liveConnections().filter((conn) => conn.writable);
    if (writable.length === 0) return void 0;
    writable.sort(sortByFocus);
    return writable[0];
  }
  pickTarget() {
    const live = this.liveConnections();
    const writable = live.filter((conn) => conn.writable);
    if (writable.length === 0) {
      return { error: live.length === 0 ? "no-page" : "no-writable-page" };
    }
    writable.sort(sortByFocus);
    return { conn: writable[0] };
  }
  summary(conn) {
    return {
      tabId: conn.tabId,
      label: conn.label,
      writable: conn.writable,
      sessionId: conn.sessionId,
      edition: conn.edition,
      client: conn.client,
      stage: conn.stage,
      note: conn.note,
      focused: conn.focused,
      connectedAt: conn.connectedAt,
      lastFocusAt: conn.lastFocusAt
    };
  }
  pingAll(write) {
    for (const conn of this.liveConnections()) {
      try {
        write(conn);
      } catch {
        this.drop(conn);
      }
    }
  }
  closeAll() {
    for (const conn of this.connections.values()) {
      conn.closed = true;
      try {
        conn.res.end();
      } catch {
      }
    }
    this.connections.clear();
  }
};

// src/host/index.ts
var name = BRIDGE_NAME;
function apply(ctx, config) {
  const webServer = ctx.get("webServer");
  if (webServer === void 0) {
    console.warn("[dsh-add-to-terminal] webServer service unavailable; bridge disabled");
    return;
  }
  const token = crypto3.randomBytes(24).toString("hex");
  const instanceId = crypto3.randomUUID();
  const edition = detectEdition(config);
  const profile = detectProfile();
  const startedAt = Date.now();
  const identityInput = {
    instanceId,
    edition,
    ...profile === void 0 ? {} : { profile },
    ...config?.label === void 0 || config.label === "" ? {} : { label: config.label }
  };
  const makeIdentity = () => createIdentity(identityInput);
  const info = () => infoResponse(makeIdentity());
  const registry = new PageRegistry(edition);
  const delivery = new DeliveryService(
    registry,
    instanceId,
    () => ctx.get("sessionQuery")
  );
  const root = config?.discoveryRoot ?? process.env.DSH_ADD_TO_TERMINAL_DISCOVERY_ROOT ?? defaultDiscoveryRoot();
  const discovery = new DiscoveryStore(root, instanceId);
  let stopped = false;
  let published = false;
  let discoveryRetryTimer;
  let pingTimer;
  let discoveryTimer;
  const publishDiscovery = (attempt = 0) => {
    if (stopped) return;
    const port = Number(webServer.port ?? 0);
    if (!Number.isFinite(port) || port <= 0) {
      if (attempt < 40) {
        discoveryRetryTimer = setTimeout(() => publishDiscovery(attempt + 1), 250);
      }
      return;
    }
    try {
      discovery.publish(makeIdentity(), token, startedAt, webServer);
      if (!published) {
        published = true;
        const where = profile === void 0 ? edition : `${edition}/${profile}`;
        console.log(`[dsh-add-to-terminal] bridge ready at ${webServer.protocol ?? "http:"}//${webServer.host ?? "127.0.0.1"}:${port} (${where})`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[dsh-add-to-terminal] could not publish discovery in ${root}: ${message}`);
    }
  };
  const routes = createRoutes({
    identity: info,
    token,
    registry,
    delivery,
    ensureDiscovery: () => publishDiscovery()
  });
  const routeDisposers = routes.map((route2) => webServer.register(route2));
  pingTimer = setInterval(() => {
    registry.pingAll((conn) => {
      conn.res.write(": ping\n\n");
    });
  }, SSE_PING_MS);
  if (typeof pingTimer.unref === "function") pingTimer.unref();
  discoveryTimer = setInterval(() => publishDiscovery(), DISCOVERY_REFRESH_MS);
  if (typeof discoveryTimer.unref === "function") discoveryTimer.unref();
  discovery.prune();
  publishDiscovery();
  ctx.effect(() => () => {
    stopped = true;
    if (pingTimer !== void 0) clearInterval(pingTimer);
    if (discoveryTimer !== void 0) clearInterval(discoveryTimer);
    if (discoveryRetryTimer !== void 0) clearTimeout(discoveryRetryTimer);
    delivery.dispose();
    registry.closeAll();
    for (const dispose of routeDisposers) {
      try {
        dispose();
      } catch {
      }
    }
    discovery.remove();
  }, "dsh-add-to-terminal: bridge routes");
}
export {
  apply,
  name
};
//# sourceMappingURL=host.js.map
