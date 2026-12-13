---
name: devbaton-read
description: DevBaton · 读取交接 / Read handoff. 读取本会话右侧面板已交接的内容。Read this chat’s last explicit handoff.
---

Read the most recent explicit DevBaton handoff in this conversation. Use MCP `read_selection` with this panel's selectionId. If the panel opened via CLI, use `npm run --silent open -- read` in the same directory and thread. From another folder, run npm with `--prefix` pointing to the DevBaton checkout and pass `--directory` with the original agent folder. Outside a paired thread pass the selection ID via `--selection`.

If pending, say the panel has no shared selection yet. For a taskId fetch the latest `task` record using action get. For brief or design references use `design_context` or `design_catalog` only for named items. Summarize what was shared and any pending decision. Reading does not authorize changes, execution or publication.
