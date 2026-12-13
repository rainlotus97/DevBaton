---
name: devbaton-assets
description: DevBaton · 设计资源 / Design assets. 查找设计稿与收集组。Browse designs and collections.
---

Use the current local directory on every launch, even in a new conversation. Call DevBaton MCP `open_workspace` with `directory` set to the absolute workspace folder and `lookupOnly: true`. For a match, append its URL-encoded `projectId` to `http://127.0.0.1:47653/?view=assets`. If unbound, use the same view without a project ID. Respect explicit project links. Stop on a stale or ambiguous binding. Without native tools, run `npm run --silent open -- assets --directory "FOLDER" --print` from the DevBaton checkout and use its URL.

In Antigravity provide the clickable link; in Codex open with `open_in_codex` and placement right. Do not change bindings, dispatch work, test or publish.
