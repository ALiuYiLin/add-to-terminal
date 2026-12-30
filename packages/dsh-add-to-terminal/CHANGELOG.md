# Changelog

## 0.4.3

### Patch Changes

- 69fe75d: Fix the DSH page bridge when more than one client instance exists on the same
  page (for example after a live plugin reload or a duplicate module load). Each
  `BridgePageClient` now generates an in-memory `tabId` per instance instead of
  sharing `sessionStorage`, so duplicate instances no longer open the same SSE
  stream id and repeatedly evict each other. Contexts without `ctx.slots` no
  longer start a bridge client, and the page bridge's cleanup is registered with
  `ctx.effect` so Cordis releases the SSE stream, timers and listeners on
  plugin unload/HMR. Added client regressions for slots-less contexts, duplicate
  instances, and effect-owned disposal.

## 0.4.2

### Patch Changes

- e645eb1: Widen `engines.dsh` from `^0.3.0-rc.2` to `^0.4.0-rc.2`. DSH Desktop 0.4.0-rc.2
  was refusing the 0.4.1 bundle with `incompatible-version` before loading it, so
  the bridge Host never registered its routes and the VS Code extension could not
  discover or reach DSH. The plugin only uses surfaces that still exist in
  0.4.0-rc.2 (`webServer.register` with `auth: 'anonymous'`, the
  `conversation.input.left` slot and `inputActions.captureInsertion` /
  `insertText`).

## 0.4.1

### Patch Changes

- baea16c: Fix DSH page state after system sleep/resume: bind each composer seat with a generation token, attach a monotonic revision to page reports, periodically reconcile the active page state, and make the Host ignore older reports that arrive late.

## 0.4.0 — Protocol v1 / DSH 0.3 auth / automatic target

- **Explicit route admission**: DSH 0.3 requires `auth` on route registrations. Extension-facing `/v1/info`, `/v1/status`, `/v1/context` and `/v1/push` declare `anonymous` at the DSH layer and keep their own bridge-token/Origin checks; page-facing `/v1/stream`, `/v1/present` and `/v1/ack` require DSH authentication and same-origin. This fixes the 401 that previously looked like "no connected DSH page".
- **Protocol v1**: routes moved under `/dsh-add-to-terminal/v1`; all request/response shapes, discovery records, guards and route names live in `@add-to-terminal/protocol`. Major protocol mismatches are detected during discovery.
- **Automatic active-session target**: `GET /v1/status` reports the active writable session; `POST /v1/push` picks the most recently focused writable page. No target list or page-picker API is exposed. The extension no longer needs to remember a page.
- **Discovery schema 3**: per-instance records only; legacy `bridge.json` is no longer written or read. Discovery includes protocol, plugin version and the actual bound scheme/host.
- **No implicit page queue**: a composer that is not mounted receives `no-composer`; the Host returns the failure immediately. Successful and failed writes are idempotent by nonce and re-acknowledged on duplicates.
- **Lifecycle cleanup**: connection/state is owned by the Client `apply` instance instead of module globals; every listener, timer, stream and slot registration is disposed on unload/HMR.
- **Server config**: added `engines.dsh: ^0.3.0-rc.2`; `host.ts`/`client.ts` split into `src/host` and `src/client`; build uses esbuild while `tsc` remains the type check.
- **Tests**: host suite (37 checks) covers explicit route admission, token/origin checks, page auth, auto-target focus, SSE, idempotent ack, timeout and discovery cleanup; client suite (30 checks) covers ping gating, no queue, idempotency, composer unmount and web/desktop editions.

## 0.3.0 — DSH Desktop

Same bridge, both DSH surfaces: references selected in VS Code land in the
composer draft of a **DSH Web** tab or the **DSH Desktop** window, unsubmitted.
DSH Desktop serves its window from the internal `dsh-app://app` origin and
forwards page requests to the Host, so the page half needed no transport change;
the work was discovery, identity and edition reporting.

- **Multi-instance discovery**: every running DSH host now publishes
  `<tmp>/dsh-add-to-terminal/instances/<instanceId>.json` (URL, token, edition,
  profile, pid, versions), atomically written and removed on dispose. The legacy
  `bridge.json` is still maintained for older extension versions and is never
  stolen from another live instance. DSH Desktop and `dsh web` can therefore run
  side by side.
- **Identity on `/ping`**: `instanceId`, `edition` (`desktop` | `web`), `profile`,
  `pluginVersion`, so the extension can label a bridge without trusting the file.
- **Edition reporting**: the page half reports `edition` on `/present`
  (`location.protocol === 'dsh-app:'` ⇒ desktop), and every target in
  `/targets` carries it. `/targets` also returns the bridge identity.
- **Routing guard**: `/push` accepts an optional `instanceId`; a mismatch answers
  `wrong-instance` instead of writing into the wrong DSH.
- **Edition detection** (host): the `dsh-desktop-host` fork entry, or an IPC
  host process, marks Desktop; `DSH_ADD_TO_TERMINAL_EDITION` / plugin `edition`
  config can override. Detection deliberately does not key off
  `ELECTRON_RUN_AS_NODE` alone, which everything the shell spawns inherits.
- **Suites**: host 32 checks (identity, instance + legacy files, stale-instance
  preference, `wrong-instance`, two-instance coexistence and disposal), client
  31 checks (web + desktop edition reporting, plus the earlier behaviours).

## 0.2.1 — first public release

DSH-side half of the [Add to Terminal](https://github.com/ALiuYiLin/add-to-terminal) bridge:
references selected in VS Code land in the DSH Web composer draft, unsubmitted.

- **Host half**: loopback HTTP rendezvous under `/dsh-add-to-terminal`
  (`/ping`, `/targets`, `/context`, `/push`, `/stream`, `/present`, `/ack`),
  a bearer-token discovery file in the OS temp directory, SSE delivery with an
  ack, and a bounded queue-free design: nothing is written anywhere the page
  would not write it itself.
- **Client half**: one SSE connection per browser tab, session-aware label
  (`工作区 · 标题`), writes the draft through the public
  `conversation.input.left` → `inputActions` face, flashes `●` in the tab title
  so the receiving tab is obvious.
- **Page safety rules** (learned from a production incident):
  the SSE opens only after `/ping` proves the bridge answers, every reconnect
  goes through that probe with exponential backoff, module registration cannot
  throw into the boot audit, and `apply()` never throws. Without these, a page
  whose backend has no bridge sits in a hot `text/html` MIME-error retry loop
  and starves the app's own connection budget.
- **Host robustness**: the discovery file is republished on connect and every
  30 s (self-healing), and a disposing instance never deletes a newer
  instance's file — safe under live plugin reloads.
- **Diagnostics**: `/targets` reports each page's `client` build, `stage`
  (`loaded → applied → slot-registered → seated`), and last client-side `note`.
- TypeScript sources (`src/`) compiled to `lib/`; `npm run check` runs the
  host and client suites against the compiled output.

Known limitation: the client half is served from the package, so after changing
it a DSH restart (or a page reload) is required — client-artifact HMR did not
pick up in-process changes in testing.
