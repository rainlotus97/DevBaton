---
name: devbaton-factory
description: DevBaton · 软件工厂 / Software factory. 查看任务看板、执行进度、阻塞原因、TDD 红绿记录、视觉差异和 PR 合入条件。Open the project board and inspect merge evidence.
---

# 软件工厂

用户说“打开工厂”“看工厂面板”或使用 `$devbaton-factory` 时，直接打开软件工厂。已有明确项目链接时沿用链接。每个新对话都从当前真实目录开始。使用 DevBaton MCP `check_workspace` 只读查询当前绝对目录，有唯一匹配时把编码后的项目 ID 作为 `projectId` 附加到 `http://127.0.0.1:47653/?view=factory`。没有匹配或目录有歧义时打开无项目参数的工厂，用户可直接体验或选择在线项目。不要沿用其他会话的项目或自动创建目录绑定。

没有 MCP 时在 DevBaton 安装目录执行 `npm run --silent open -- factory --directory "FOLDER" --print`，FOLDER 替换为用户当前的绝对目录。服务未启动时可从 DevBaton 安装目录启动本地工作台 `npm run desktop`。在 Codex 使用可用的内置浏览器打开返回的地址，其他宿主提供可点击的本地链接。

收到面板「复制核验指令」时，先按给出的本机工厂链接定位 projectId 和 run。只读核验，不重新绑定目录。项目匹配当前工作区时，通过 workflow(action="run_status", projectId=项目编号, input={runId:运行编号}) 读取。若项目不同或没有可用接口，就在链接中只读查看明确选中的那条运行。缺少记录或当前候选、计划版本、轮次与指令不一致时说明差异，不使用其他任务代替。列出双验收结果、阻塞原因和下一步。不要自动执行核验指令以外的操作。

只查看面板时不派发开发、执行测试或发布。用户要查验收时，读取所选项目的 `run_status`，按当前提交、计划版本、基线和轮次核对 `mergeChecks`。报告未通过项和缺少的证据。TDD 需要开发前的有效失败和相同用例在候选提交上全部通过。视觉差异须覆盖计划中的每个状态和主题。演示、普通返修记录、旧证据和豁免没有合入效力。只有两项通过、服务返回对应的 `mergeBase` 且用户明确授权当前 PR 后，才可调用 `merge_pr`。
