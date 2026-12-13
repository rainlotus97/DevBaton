---
name: devbaton-brief
description: DevBaton · 从需求开始 / Requirements. 从文档和设计稿规划任务与用例。Plan tasks and cases from documents and designs.
---

Open a DevBaton requirements panel for the agent's current folder. Call MCP `open_workspace` with the actual absolute `directory`, `mode` set to `brief` and the requested collection if any. Keep selectionId for this conversation. Without native tools run `npm run --silent open -- brief --print` from the DevBaton checkout. For a different folder use `npm --prefix "CHECKOUT" run --silent open -- brief --directory "FOLDER" --print`.

In Antigravity, `open_workspace` opens the built-in DevBaton MCP App side pane natively; otherwise use the complete returned URL including its private fragment (in Codex use `open_in_codex` with a browser target and placement right, or provide the clickable local link). Opening the panel does not save an item or start work. After explicit handoff, read the selection in this conversation (`devbaton-read`).
