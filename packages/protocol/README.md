# @add-to-terminal/protocol

Private workspace package holding the versioned wire contract between the Add to Terminal VS Code extension and the DSH bridge plugin.

- `PROTOCOL_VERSION = 1` and route prefix `/dsh-add-to-terminal/v1`
- `DISCOVERY_SCHEMA = 3` for per-instance files under `<os.tmpdir()>/dsh-add-to-terminal/instances/`
- Shared types for discovery, info, status, context, push, present, ack and SSE messages
- Optional monotonic `present` revisions so the Host can discard stale page-state reports after sleep/resume
- Runtime guards so both sides validate untrusted boundaries from the same source of truth

The package has no VS Code, DSH, Node or DOM runtime dependencies. Both products bundle it at build time, so it does not need to be published or installed in a DSH profile.

```bash
pnpm --filter @add-to-terminal/protocol build
pnpm --filter @add-to-terminal/protocol check
```

Build output is written to `dist/` (CJS, ESM and declarations) and is ignored by git. Root `pnpm build` builds this package before the extension and plugin.
