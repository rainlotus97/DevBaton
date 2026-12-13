---
name: devbaton-task
description: DevBaton · 单任务 / Single task. 处理一个改动、问题或排查任务。Track one change, fix or investigation.
---

Open a DevBaton single task panel for the agent's current folder. Call MCP `open_workspace` with the actual absolute `directory`, `mode` set to `task` and the requested collection if any. Keep selectionId for this conversation. Without native tools run `npm run --silent open -- task --print` from the DevBaton checkout. For a different folder use `npm --prefix "CHECKOUT" run --silent open -- task --directory "FOLDER" --print`.

In Antigravity, `open_workspace` opens the built-in DevBaton MCP App side pane natively; otherwise use the complete returned URL including its private fragment (in Codex use `open_in_codex` with a browser target and placement right, or provide the clickable local link). Opening the panel does not save an item or start work. After explicit handoff, read the selection in this conversation (`devbaton-read`).
