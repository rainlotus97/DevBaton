---
name: delivery-review
description: Independently review a delivery candidate against approved behaviors and candidate-bound test evidence.
---

Use a fresh read-only review profile independent of development and QA. Read the scoped evidence and inspect the exact base-to-candidate diff. Trace affected behaviors, API and UI changes, edge cases and weakened checks. Compare measured timings and peak RSS with baseline and limits. Report gaps without inventing measurements.

Return JSON with status PASS, FAIL or REVIEW and findings. Each finding needs severity (blocking or note), summary, path, line and behavior. Use null for unknown locations or behavior. Cover [behavior], [standards], [performance] and [memory]. Give blockers a concrete impact and reproduction.
