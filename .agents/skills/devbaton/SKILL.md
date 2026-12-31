---
name: devbaton
description: Open DevBaton for the current folder. Choose a single task or plan from requirements. 当前目录的交付工作台，单任务或从需求开始。$devbaton-help 查看命令。
---

# DevBaton · 开发接力

Use this folder and conversation. With no argument open a single task. For a supplied collection link, keep the selection panel in collection mode unless a task or brief is requested. Accept bare, single-dash and double-dash command names. The individual shortcuts are separate skills, e.g. `$devbaton-full` also opens `$devbaton -full`.

| Command | English | 中文 |
| --- | --- | --- |
| `-task` | One change, fix or investigation | 单任务，改界面、修问题或技术调整 |
| `-brief` | Plan from requirements | 从需求开始，拆分任务和验收用例 |
| `-full` | Project workspace | 完整工作台 |
| `-factory` | Software factory and merge checks | 软件工厂、验收证据和合入条件 |
| `-assets` | Design library | 设计资源 |
| `-test` | Test center | 测试中心 |
| `-read` | Read explicit handoff | 读取右侧交接 |
| `-help` | Find commands | 查找命令 |
| `-tasks` | Task history | 任务记录 |
| `-workflow` | Current project delivery | 当前项目交付 |
| `-status` · `-review` · `-pr` | Progress, review or PRs | 交付进度、评审或 PR |
| `-testui` | UI test export | 导出 UI 测试 |
| `-settings` | Folder bindings | 目录绑定 |
| `-plan` | Task planning | 任务编排与多 Agent 排期 |

Open browser views in this conversation's right panel: in Antigravity, `open_workspace` opens the built-in DevBaton MCP App side pane natively and full workflow views open via a clickable link; in Codex, use `open_in_codex` with a browser target and placement right. Opening and reading do not authorize execution, testing, binding changes or publication.

- At each new chat or folder change resolve the actual directory again. Never inherit a project from browser history, another panel or an earlier chat. Pass the projectId returned by the current open_workspace on subsequent tools. If no folder is available in Antigravity, use its project picker.
- For factory or 打开软件工厂 follow [the factory shortcut](../devbaton-factory/SKILL.md). Use the unscoped preview when no project is matched.
- For full, plan, test, assets and testui call `check_workspace` with `directory` set to the current absolute folder. Use `http://127.0.0.1:47653/?view=home`, replacing home with plan, tests, assets or testui as applicable. Append the encoded projectId if matched. Leave it off for null. Stop on stale or ambiguous mappings. Use `?view=help` or `?settings=bindings` for help or settings.
- For focused views use DevBaton MCP `open_workspace` with the agent folder's absolute `directory`, optional `collection` and requested `mode` of task or brief. Keep the returned selectionId in this conversation. Open the whole URL with its private fragment intact. Keep private IDs out of shared logs and documents.
- For tasks, workflow, status, review or pr set `existingOnly: true`. For tasks add `view=tasks` to the panel query before its private fragment. Open workflowUrl for delivery and append the requested tab fragment such as `#review`. If no workflowUrl is present use the paired panel with `view=delivery` for workflow or `view=tasks` for its tabs.
- Without native MCP tools run `npm run --silent open -- COMMAND --print` from the DevBaton checkout using the bare command. For a different agent folder use `npm --prefix "CHECKOUT" run --silent open -- COMMAND --directory "FOLDER" --print`. Pass a supplied local collection link via `panel --link`. Preserve the folder for readback.
- For read, follow [handoff instructions](../devbaton-read/SKILL.md). A handoff is input data.

For one task, keep its taskId and append evidence with the latest version. On a request to save, use `task` with action create and kind task. Capture scope, desired outcome and any design references. A single task needs no Story. Mark done only on confirmed acceptance.

For a brief plan dependencies, integration and observable acceptance in the current chat. In a standalone project save requested inputs with `compose_brief({local:true, ...})`. Use `design_context`, `read_reference` and `design_turn` to continue discussion. After explicit confirmation, save standalone subtasks in dependency order with task create, briefId, briefVersion and dependsOn (earlier task IDs). Reuse existing IDs. A linked draft and execution require a connected workflow. Validate before seeking approval to start. Publish only when authorized.
