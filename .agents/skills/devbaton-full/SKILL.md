---
name: devbaton-full
description: DevBaton · 完整工作台 / Project workspace. 回到当前项目的任务看板。Resume the selected project and task board.
---

Use the current local directory on every launch, even in a new conversation. Call DevBaton MCP `check_workspace` with `directory` set to the absolute workspace folder. For a match, append its URL-encoded `projectId` to `http://127.0.0.1:47653/?view=home`. If unbound, use the same view without a project ID. Respect explicit project links. Stop on a stale or ambiguous binding. Without native tools, run `npm run --silent open -- full --directory "FOLDER" --print` from the DevBaton checkout and use its URL.

In Antigravity provide the clickable link; in Codex open with `open_in_codex` and placement right. Do not change bindings, dispatch work, test or publish.

When the user explicitly asks for the software factory, use $devbaton-factory. A local task board can be viewed without changing any folder bindings.
