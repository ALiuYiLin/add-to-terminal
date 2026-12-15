---
"dsh-add-to-terminal": patch
---

Fix DSH page state after system sleep/resume: bind each composer seat with a generation token, attach a monotonic revision to page reports, periodically reconcile the active page state, and make the Host ignore older reports that arrive late.
