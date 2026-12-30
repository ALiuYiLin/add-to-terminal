"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // ../protocol/dist/index.mjs
  var BRIDGE_NAME = "dsh-add-to-terminal";
  var PROTOCOL_VERSION = 1;
  var BRIDGE_ROUTE = "/dsh-add-to-terminal";
  var API_PREFIX = `${BRIDGE_ROUTE}/v1`;
  var MAX_BODY_BYTES = 64 * 1024;
  var STALE_INSTANCE_MS = 7 * 24 * 60 * 60 * 1e3;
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
  function isFiniteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }
  function isNonEmptyString(value) {
    return typeof value === "string" && value.length > 0;
  }
  function isDshEdition(value) {
    return value === "desktop" || value === "web" || value === "cli" || value === "unknown";
  }
  function isOptionalString(value) {
    return value === void 0 || typeof value === "string";
  }
  function isInfoResponse(raw) {
    if (!isRecord(raw)) return false;
    if (raw.ok !== true || raw.bridge !== BRIDGE_NAME) return false;
    if (!isFiniteNumber(raw.protocol) || raw.protocol <= 0) return false;
    if (!isFiniteNumber(raw.schema) || !isNonEmptyString(raw.instanceId) || !isDshEdition(raw.edition)) return false;
    if (!isNonEmptyString(raw.pluginVersion) || !isNonEmptyString(raw.route) || !isFiniteNumber(raw.time)) return false;
    return isOptionalString(raw.profile) && isOptionalString(raw.label);
  }
  function parseStreamItem(raw) {
    if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.text !== "string") return void 0;
    if (!isFiniteNumber(raw.ts)) return void 0;
    return {
      nonce: raw.nonce.slice(0, MAX_NONCE_CHARS),
      text: raw.text,
      ts: raw.ts
    };
  }
  function parseStreamHello(raw) {
    if (!isRecord(raw) || !isNonEmptyString(raw.tabId) || !isNonEmptyString(raw.route)) return void 0;
    if (!isNonEmptyString(raw.instanceId) || !isDshEdition(raw.edition) || !isFiniteNumber(raw.protocol)) return void 0;
    return {
      tabId: raw.tabId,
      route: raw.route,
      instanceId: raw.instanceId,
      edition: raw.edition,
      protocol: raw.protocol
    };
  }
  function isProtocolCompatible(protocol) {
    return protocol === PROTOCOL_VERSION;
  }

  // src/client/connection.ts
  var MAX_PROCESSED = 100;
  var PROBE_MIN_MS = 3e3;
  var PROBE_MAX_MS = 6e4;
  var FLASH_MS = 6e3;
  var PRESENT_INTERVAL_MS = 15e3;
  var BridgePageClient = class {
    constructor(options = {}) {
      __publicField(this, "tabId");
      __publicField(this, "edition");
      __publicField(this, "processed", /* @__PURE__ */ new Map());
      __publicField(this, "windowRef");
      __publicField(this, "documentRef");
      __publicField(this, "es", null);
      __publicField(this, "bound", null);
      __publicField(this, "draft", "");
      __publicField(this, "label");
      __publicField(this, "stageValue", "loaded");
      __publicField(this, "noteValue", null);
      __publicField(this, "titleObserver", null);
      __publicField(this, "flashTimer");
      __publicField(this, "probeTimer");
      __publicField(this, "presentTimer");
      __publicField(this, "backoffMs", PROBE_MIN_MS);
      __publicField(this, "bindingVersion", 0);
      __publicField(this, "presentRevision", 0);
      __publicField(this, "stopped", false);
      __publicField(this, "onFocusChange", () => this.present());
      this.windowRef = options.window ?? window;
      this.documentRef = options.document ?? document;
      this.tabId = this.createTabId();
      this.edition = this.windowRef.location.protocol === "dsh-app:" ? "desktop" : "web";
      const title = String(this.documentRef.title || "").replace(/^●\s*/u, "").trim();
      this.label = title === "" ? "DSH \u9875\u9762" : title;
    }
    get currentStage() {
      return this.stageValue;
    }
    start() {
      this.windowRef.addEventListener("focus", this.onFocusChange);
      this.windowRef.addEventListener("blur", this.onFocusChange);
      this.windowRef.addEventListener("online", this.onFocusChange);
      this.documentRef.addEventListener("visibilitychange", this.onFocusChange);
      this.watchTitle();
      this.presentTimer = setInterval(() => {
        if (this.es !== null) this.present();
      }, PRESENT_INTERVAL_MS);
      void this.probeAndConnect();
    }
    dispose() {
      this.stopped = true;
      this.windowRef.removeEventListener("focus", this.onFocusChange);
      this.windowRef.removeEventListener("blur", this.onFocusChange);
      this.windowRef.removeEventListener("online", this.onFocusChange);
      this.documentRef.removeEventListener("visibilitychange", this.onFocusChange);
      this.titleObserver?.disconnect();
      this.titleObserver = null;
      if (this.flashTimer !== void 0) clearTimeout(this.flashTimer);
      this.flashTimer = void 0;
      if (this.probeTimer !== void 0) clearTimeout(this.probeTimer);
      this.probeTimer = void 0;
      if (this.presentTimer !== void 0) clearInterval(this.presentTimer);
      this.presentTimer = void 0;
      this.es?.close();
      this.es = null;
      this.bindingVersion += 1;
      this.bound = null;
      this.processed.clear();
    }
    setStage(stage) {
      this.stageValue = stage;
    }
    note(where, error) {
      const message = error instanceof Error ? error.message : String(error);
      this.noteValue = `${where}: ${message}`.slice(0, 280);
      console.warn(`[dsh-add-to-terminal] ${this.noteValue}`);
    }
    setDraft(draft) {
      this.draft = typeof draft === "string" ? draft : "";
    }
    setLabel(next) {
      if (this.label === next) return;
      this.label = next;
      this.present();
    }
    /**
     * Bind this seat's composer and return a release function tied to this
     * exact binding. A cleanup from an old/remounted seat therefore cannot
     * clear a newer binding that happens to share the same sessionId.
     */
    bindComposer(sessionId, inputActions) {
      const binding = ++this.bindingVersion;
      this.bound = inputActions === void 0 ? null : { sessionId, inputActions };
      this.stageValue = inputActions === void 0 ? "seated-no-actions" : "seated";
      this.present();
      return () => {
        if (this.bindingVersion !== binding) return;
        this.bindingVersion += 1;
        this.bound = null;
        this.stageValue = "unseated";
        this.present();
      };
    }
    /**
     * One stream identity per BridgePageClient instance. Keeping this in memory
     * (instead of sessionStorage) stops duplicate modules or injected script
     * contexts on the same page from sharing a tabId and evicting each other's
     * SSE connection forever. Reconnects of this instance keep the same id.
     */
    createTabId() {
      try {
        if (typeof this.windowRef.crypto?.randomUUID === "function") {
          const compact = this.windowRef.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
          if (compact.length === 8) return compact;
        }
      } catch {
      }
      return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
    }
    post(path, payload) {
      try {
        const request = fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true
        });
        void request.catch(() => void 0);
      } catch {
      }
    }
    present() {
      this.presentRevision = Math.max(Date.now(), this.presentRevision + 1);
      this.post(API_ROUTES.present, {
        tabId: this.tabId,
        revision: this.presentRevision,
        label: this.label,
        writable: this.bound !== null,
        sessionId: this.bound === null ? null : this.bound.sessionId,
        edition: this.edition,
        client: "0.4.2",
        stage: this.stageValue,
        note: this.noteValue,
        focused: typeof this.documentRef.hasFocus === "function" ? this.documentRef.hasFocus() : true
      });
    }
    ack(nonce, ok, reason) {
      this.post(API_ROUTES.ack, { nonce, ok, ...reason === void 0 ? {} : { reason } });
    }
    scheduleProbe() {
      if (this.stopped || this.probeTimer !== void 0) return;
      const delay = this.backoffMs;
      this.backoffMs = Math.min(this.backoffMs * 2, PROBE_MAX_MS);
      this.probeTimer = setTimeout(() => {
        this.probeTimer = void 0;
        void this.probeAndConnect();
      }, delay);
    }
    /**
     * Open a stream only after the backend proves it serves this bridge. Without
     * the probe, an in-app fallback could answer with HTML and trigger a hot
     * EventSource retry loop that starves the page's connection budget.
     */
    async probeAndConnect() {
      if (this.stopped || this.es !== null) return;
      let ready = false;
      try {
        const response = await fetch(API_ROUTES.info, { cache: "no-store" });
        if (response.ok) {
          const payload = await response.json();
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
    openStream() {
      if (this.stopped || this.es !== null) return;
      let es;
      try {
        es = new EventSource(`${API_ROUTES.stream}?tabId=${encodeURIComponent(this.tabId)}`);
      } catch {
        this.scheduleProbe();
        return;
      }
      this.es = es;
      es.addEventListener("hello", (event) => {
        try {
          const hello = parseStreamHello(JSON.parse(String(event.data)));
          if (hello === void 0 || !isProtocolCompatible(hello.protocol)) {
            this.note("hello", new Error("incompatible stream hello"));
          }
        } catch (error) {
          this.note("hello", error);
        }
        this.present();
      });
      es.addEventListener("open", () => {
        this.backoffMs = PROBE_MIN_MS;
        this.present();
      });
      es.addEventListener("item", (event) => {
        let payload;
        try {
          payload = parseStreamItem(JSON.parse(String(event.data)));
        } catch {
          return;
        }
        if (payload === void 0) return;
        this.deliverItem(payload);
      });
      es.onerror = () => {
        try {
          es.close();
        } catch {
        }
        if (this.es === es) this.es = null;
        this.scheduleProbe();
      };
    }
    decorate(text) {
      return this.draft !== "" && !/\s$/u.test(this.draft) ? `
${text}` : text;
    }
    writeDraft(text) {
      const bound = this.bound;
      if (bound === null) return false;
      const actions = bound.inputActions;
      if (typeof actions.captureInsertion !== "function" || typeof actions.insertText !== "function") return false;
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
    deliverItem(item) {
      const duplicate = this.processed.get(item.nonce);
      if (duplicate !== void 0) {
        this.ack(item.nonce, duplicate.ok, duplicate.reason);
        return;
      }
      let result;
      if (this.bound === null) {
        result = { ok: false, reason: "no-composer" };
      } else if (this.writeDraft(this.decorate(item.text))) {
        result = { ok: true };
        this.flashTitle();
      } else {
        result = { ok: false, reason: "insert-failed" };
      }
      this.processed.set(item.nonce, result);
      while (this.processed.size > MAX_PROCESSED) {
        const oldest = this.processed.keys().next().value;
        if (oldest === void 0) break;
        this.processed.delete(oldest);
      }
      this.ack(item.nonce, result.ok, result.reason);
    }
    flashTitle() {
      if (!this.documentRef.title.startsWith("\u25CF ")) {
        this.documentRef.title = `\u25CF ${this.documentRef.title}`;
      }
      if (this.flashTimer !== void 0) clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flashTimer = void 0;
        if (this.documentRef.title.startsWith("\u25CF ")) {
          this.documentRef.title = this.documentRef.title.slice(2);
        }
      }, FLASH_MS);
    }
    watchTitle() {
      if (typeof MutationObserver === "undefined") return;
      const titleElement = this.documentRef.querySelector("title");
      if (titleElement === null) return;
      this.titleObserver = new MutationObserver(() => {
        if (this.bound === null) {
          const title = String(this.documentRef.title || "").replace(/^●\s*/u, "").trim();
          const next = title === "" ? "DSH \u9875\u9762" : title;
          if (next !== this.label) {
            this.label = next;
            this.present();
          }
        }
      });
      this.titleObserver.observe(titleElement, { childList: true, characterData: true, subtree: true });
    }
  };

  // src/client/labels.ts
  function baseName(directory) {
    const trimmed = directory.replace(/[\\/]+$/u, "");
    const parts = trimmed.split(/[\\/]/u);
    return parts.length === 0 ? "" : parts[parts.length - 1] ?? "";
  }
  function pageTitle(document2) {
    return String(document2.title || "").replace(/^●\s*/u, "").trim();
  }
  function labelForSession(meta) {
    if (meta === void 0 || meta === null) return void 0;
    const workspace = typeof meta.cwd === "string" ? baseName(meta.cwd) : "";
    const rawTitle = typeof meta.title === "string" && meta.title.trim() !== "" ? meta.title.trim() : typeof meta.displayTitle === "string" ? meta.displayTitle.trim() : "";
    const title = rawTitle === workspace ? "" : rawTitle;
    if (workspace !== "" && title !== "") return `${workspace} \xB7 ${title}`;
    if (title !== "") return title;
    if (workspace !== "") return workspace;
    return void 0;
  }
  function labelForTitle(document2) {
    const title = pageTitle(document2);
    return title === "" ? "DSH \u9875\u9762" : title;
  }

  // src/client/seat.ts
  function fallbackInput(selector) {
    return selector({});
  }
  function fallbackSessions(selector) {
    return selector({ byId: {} });
  }
  function createBridgeSeat(React, client) {
    function BridgeSeat(props) {
      const selectDraft = typeof props.useInput === "function" ? props.useInput : fallbackInput;
      let draft = "";
      try {
        draft = selectDraft((state) => state === null || state === void 0 ? "" : String(state.draft ?? ""));
      } catch (error) {
        client.note("useInput", error);
      }
      const sessionId = props.sessionId ?? null;
      const selectSessions = typeof props.useSessions === "function" ? props.useSessions : fallbackSessions;
      let sessionLabel;
      try {
        const meta = selectSessions((state) => state === null || state === void 0 ? null : state.byId?.[sessionId ?? ""] ?? null);
        sessionLabel = labelForSession(meta);
      } catch (error) {
        client.note("useSessions", error);
      }
      React.useEffect(() => {
        try {
          client.setDraft(draft);
        } catch (error) {
          client.note("draft effect", error);
        }
      }, [draft]);
      React.useEffect(() => {
        try {
          client.setLabel(sessionLabel ?? labelForTitle(document));
        } catch (error) {
          client.note("label effect", error);
        }
      }, [sessionLabel]);
      React.useEffect(() => {
        let release;
        try {
          release = client.bindComposer(sessionId, props.inputActions);
        } catch (error) {
          client.note("bind effect", error);
        }
        return () => {
          try {
            release?.();
          } catch (error) {
            client.note("unbind effect", error);
          }
        };
      }, [sessionId, props.inputActions]);
      return null;
    }
    return BridgeSeat;
  }

  // src/client/module.ts
  var SLOT_KEY = "conversation.input.left";
  var SLOT_ID = "dsh-add-to-terminal";
  var SLOT_ORDER = 95;
  function createClientModule(React) {
    function apply(ctx) {
      const slots = ctx.slots;
      if (slots === void 0) {
        return () => {
        };
      }
      let client;
      let disposeSeat;
      const start = () => {
        let page;
        try {
          page = new BridgePageClient();
          client = page;
          page.start();
          const active = page;
          const seat = createBridgeSeat(React, active);
          const injected = slots.inject(SLOT_KEY, () => {
            if (client !== active) return () => {
            };
            active.setStage("slot-registered");
            return slots.register(
              { name: SLOT_KEY, id: SLOT_ID, order: SLOT_ORDER },
              seat
            );
          });
          disposeSeat = typeof injected === "function" ? injected : void 0;
          if (active.currentStage === "loaded") active.setStage("applied");
        } catch (error) {
          page?.note("apply", error);
          try {
            page?.dispose();
          } catch {
          }
          if (client === page) client = void 0;
          page = void 0;
        }
        return () => {
          try {
            disposeSeat?.();
          } catch {
          }
          disposeSeat = void 0;
          try {
            page?.dispose();
          } catch {
          }
          if (client === page) client = void 0;
        };
      };
      if (typeof ctx.effect === "function") {
        ctx.effect(start, "dsh-add-to-terminal: page bridge");
        return () => {
        };
      }
      return start();
    }
    return {
      name: SLOT_ID,
      inject: ["slots"],
      apply
    };
  }

  // src/client/index.ts
  var loader = window.__ModuleLoader__;
  if (loader !== void 0) {
    try {
      loader.load({
        id: "dsh-add-to-terminal",
        factory(require2) {
          const React = require2("react");
          return createClientModule(React);
        }
      });
    } catch (error) {
      console.warn("[dsh-add-to-terminal] client registration skipped:", error);
    }
  }
})();
//# sourceMappingURL=client.js.map
