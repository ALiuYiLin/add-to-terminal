# Changelog

## 0.8.0 — Global DSH delivery switch

- **Status bar control**: the DSH status item now shows connection state (`已连接`, `无页面`, `无输入框`, `未连接`, `连接异常`) and acts as a one-click global pause/resume switch. Pausing stops all DSH polling and forces terminal delivery immediately; it does not shut down DSH or modify `destination`.
- **Global persistence**: the switch is stored in VS Code `globalState` under a new key; the old workspace-level disconnected flag is not read. Rapid toggles are serialized, persistence failures roll back in memory, and failed saves are reported.
- **Interaction rules**: a manual pause wins over `destination=both` and `fallbackToTerminal=false`; `destination=terminal` shows terminal mode and disables the toggle. Stale status responses that arrive after pausing are discarded.
- **Commands**: added `Add to Terminal: 切换 DSH 投递`; `刷新 DSH 状态` remains for an explicit refresh, while polling runs automatically only when DSH delivery is active.
- **Tests**: offline suite now has 71 checks, including global preference persistence/rollback, pause precedence, status item state mapping, polling lifecycle and stale-response handling.

## 0.7.0 — Automatic DSH session target

- **Refactored architecture**: `extension.ts` is now a composition root; capture, rendering, delivery policy, settings, logging, DSH transport and status UI are separate modules. The extension is bundled with esbuild; `vscode` stays external.
- **Versioned protocol**: talks to DSH plugin 0.4.0 through `/dsh-add-to-terminal/v1` and `@add-to-terminal/protocol`. Discovery uses schema 3; legacy single-file `bridge.json` is ignored.
- **Automatic target**: removed the DSH page tree, page Quick Pick, target memory and disconnect-state UI. References go to the currently selected DSH session automatically; the status bar shows the active session and can refresh it.
- **DSH 0.3 auth compatibility**: extension-facing bridge routes use their capability token rather than a DSH cookie; authentication failures and protocol mismatches are now surfaced as bridge problems instead of silently looking like "no pages".
- **Reliability**: idempotent nonces, no page-side implicit queue, no automatic terminal fallback after an uncertain/possibly-written DSH delivery, and a clear distinction between "DSH not in play" and a definite DSH failure.
- **Path fix**: DSH relative `@mentions` are now computed relative to the current DSH session cwd, so a session rooted below the VS Code workspace folder no longer yields broken paths.
- **Tests**: offline suite (45 checks) covers terminal/DSH rendering, fallback policy, discovery/preference/fatal states, token mismatch, status, focus and uncertain-write behavior.

## 0.6.1

- Last release of the pre-protocol architecture (DSH plugin 0.3.x compatible).
