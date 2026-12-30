---
"dsh-add-to-terminal": patch
---

Widen `engines.dsh` from `^0.3.0-rc.2` to `^0.4.0-rc.2`. DSH Desktop 0.4.0-rc.2
was refusing the 0.4.1 bundle with `incompatible-version` before loading it, so
the bridge Host never registered its routes and the VS Code extension could not
discover or reach DSH. The plugin only uses surfaces that still exist in
0.4.0-rc.2 (`webServer.register` with `auth: 'anonymous'`, the
`conversation.input.left` slot and `inputActions.captureInsertion` /
`insertText`).
