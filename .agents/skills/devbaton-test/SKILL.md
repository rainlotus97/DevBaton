---
name: devbaton-test
description: DevBaton · 测试中心 / Test center. 查看用例、测试执行与证据。Inspect cases, test runs and evidence.
---

Use the current local directory on every launch, even in a new conversation. Call DevBaton MCP `check_workspace` with `directory` set to the absolute workspace folder. For a match, append its URL-encoded `projectId` to `http://127.0.0.1:47653/?view=tests`. If unbound, use the same view without a project ID. Respect explicit project links. Stop on a stale or ambiguous binding. Without native tools, run `npm run --silent open -- test --directory "FOLDER" --print` from the DevBaton checkout and use its URL.

In Antigravity provide the clickable link; in Codex open with `open_in_codex` and placement right. Do not change bindings, dispatch work, test or publish.

For the TDD baseline, candidate and visual comparison together, open $devbaton-factory. Report missing or stale evidence as unverified.
