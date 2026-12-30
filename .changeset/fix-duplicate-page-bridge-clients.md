---
"dsh-add-to-terminal": patch
---

Fix the DSH page bridge when more than one client instance exists on the same
page (for example after a live plugin reload or a duplicate module load). Each
`BridgePageClient` now generates an in-memory `tabId` per instance instead of
sharing `sessionStorage`, so duplicate instances no longer open the same SSE
stream id and repeatedly evict each other. Contexts without `ctx.slots` no
longer start a bridge client, and the page bridge's cleanup is registered with
`ctx.effect` so Cordis releases the SSE stream, timers and listeners on
plugin unload/HMR. Added client regressions for slots-less contexts, duplicate
instances, and effect-owned disposal.
