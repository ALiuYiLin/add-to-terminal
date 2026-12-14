# Add to Terminal

Monorepo for the **Add to Terminal** toolchain: select code in VS Code, press one key, and the reference lands in the input draft you are actually typing in — a terminal, or the **currently selected DSH session** (DSH Desktop or DSH Web).

```text
packages/
  protocol/                 Versioned wire contract shared by both products
  vscode-add-to-terminal/   VS Code extension: capture, render, delivery policy, UI adapters
  dsh-add-to-terminal/      DSH bundle: Host web bridge + browser-side composer writer
```

The DSH plugin package is one bundle with two halves: a Cordis Host plugin under `lib/host.js` and a browser module under `lib/client.js`. Both halves include the protocol package at build time; neither needs a runtime dependency on it.

## How the pieces work together

```text
VS Code extension
  └─ HTTP /dsh-add-to-terminal/v1/* + bridge capability token
       └─ DSH Host plugin
            └─ SSE stream authenticated by DSH's own page credentials
                 └─ DSH page client
                      └─ composer draft of the currently selected session
```

- The VS Code extension discovers running DSH instances from per-instance files under `<os.tmpdir()>/dsh-add-to-terminal/instances/`. DSH Desktop is preferred when more than one instance is live; `addToTerminal.dshUrl` / `addToTerminal.dshToken` can pin one explicitly.
- There is **no page list, page picker, or remembered page**. The Host chooses the active writable page and the extension delivers automatically. In DSH Desktop the selected session's composer is the target; switching sessions switches the target without any extra UI.
- The status bar item shows whether the bridge is reachable and which DSH session would receive the next reference. Clicking it toggles a **global DSH delivery switch**: when off, the extension stops probing DSH and sends references to the terminal. The switch is stored in VS Code `globalState` (not per workspace), and it never shuts down DSH itself.
- Extension-facing routes are explicitly declared `auth: 'anonymous'` at the DSH layer because they own a plugin capability token instead. Page-facing routes use DSH's normal required authentication and same-origin checks.
- Discovery records use schema 3 and protocol version 1. Legacy `bridge.json` files are no longer written or read.
- Delivery is idempotent by nonce, there is no implicit page-side write queue, and an uncertain write never silently fans out to the terminal.

The protocol is documented in [`packages/protocol/README.md`](packages/protocol/README.md). Per-package details:

- [`packages/dsh-add-to-terminal/README.md`](packages/dsh-add-to-terminal/README.md)
- [`packages/vscode-add-to-terminal/README.md`](packages/vscode-add-to-terminal/README.md)

## Versions and compatibility

| Component | Version | Notes |
|---|---|---|
| VS Code extension | 0.8.0 | Uses protocol v1, the `/v1` bridge API, and adds the global DSH delivery switch |
| DSH plugin | 0.4.0 | Requires DSH `^0.3.0-rc.2` |
| Wire protocol | 1 | Breaking changes bump the protocol major and the route prefix |

The extension 0.7.0+ and plugin 0.4.x speak protocol v1; 0.8.0 adds the global DSH delivery switch. An extension from the 0.6 line or a plugin from the 0.3 line will not discover or talk to the refactored counterpart. Update both and restart DSH (or reload the DSH page) after installing.

## Quick start (contributors)

```bash
pnpm install
pnpm build          # protocol -> extension -> DSH plugin
pnpm check          # builds, then runs protocol + extension + plugin offline suites
pnpm vsix           # builds and packages the VS Code extension as a .vsix
```

The DSH plugin build type-checks with `tsc` and bundles with esbuild; the generated `lib/host.js` and `lib/client.js` are what a DSH profile loads. Changes to the client half need a DSH restart or page reload.

## Installing (users)

1. **VS Code extension** — install Add to Terminal 0.8.0+ from the Marketplace or a `.vsix`.
2. **DSH plugin** — install `dsh-add-to-terminal` 0.4.0+ into the profile you actually use:

| You run | Profile | How |
|---|---|---|
| DSH Desktop | `desktop` | **Settings → Plugins** → enable/install `dsh-add-to-terminal`, or `dsh plugin --profile desktop add dsh-add-to-terminal` |
| DSH Web in a browser | `web` | **Settings → Plugins**, or `dsh plugin --profile web add dsh-add-to-terminal` |

Both surfaces use the same bundle. In DSH Desktop, select the session you want; references go there automatically.

## Development notes

- `docs/DESIGN.md` is the historical design/incident record from earlier versions. The source and package READMEs describe the current architecture.
- Do not hand-write a `link:` dependency into a DSH profile just to enable the bridge: DSH rejects startup when an explicitly enabled plugin fails to activate. Use the plugin manager or a file-path row in `cordis.patch.yml` for local debugging.
- The extension and plugin share only `packages/protocol`; neither imports the other's runtime code.

## License

MIT
