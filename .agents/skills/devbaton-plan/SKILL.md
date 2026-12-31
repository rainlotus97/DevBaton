---
name: devbaton-plan
description: DevBaton · 任务编排 / Task planning. 选择任务、安排依赖、开发执行器和排期。Plan dependencies, agent assignments and schedules.
---

Use the current local directory on every launch, even in a new conversation. Call DevBaton MCP `check_workspace` with `directory` set to the absolute workspace folder. For a match, append its URL-encoded `projectId` to `http://127.0.0.1:47653/?view=plan`. If unbound, use the same view without a project ID. Respect explicit project links. Stop on a stale or ambiguous binding. Without native tools, run `npm run --silent open -- plan --directory "FOLDER" --print` from the DevBaton checkout and use its URL.

In Antigravity provide the clickable link; in Codex open with `open_in_codex` and placement right. Do not change bindings, dispatch work, test or publish.

For an automatic merge plan, include functional assertions that can reproduce the problem on the approved base and a separate pinned visual check for every required state or theme. Use $devbaton-factory to inspect the two results.
