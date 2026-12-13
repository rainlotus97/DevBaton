---
name: delivery-test
description: Independently verify an approved candidate through the project test MCP, including real functional checks and evidence gaps.
---

Use the configured test MCP for the approved cases, platform and candidate SHA. Report unavailable devices and unexecuted steps accurately. Check each functional case's trace, step and assertion counts and last visible UI observation against its testId and expectation after the last change. API responses and builds cannot prove a UI result.

As QA, use a fresh read-only session and scoped evidence only. Preserve approved expectations. Return JSON with status PASS or FAIL and a nonempty summary. Link a reproducible failure to its approved caseId when known and omit caseId on PASS.
