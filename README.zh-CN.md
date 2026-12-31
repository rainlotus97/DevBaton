# <img src="assets/devbaton.svg" width="36" alt=""> DevBaton

[English](README.md) · **简体中文** · [使用指南](docs/guide.zh-CN.md) · [User guide](docs/guide.md)

DevBaton 是一个本地工作台。你可以从一张设计稿、一个 Bug、一项技术改动或一份需求文档开始，在当前 Agent 对话里确定范围、任务和验收标准。工作流负责执行与检查，最后由你查看证据、体验候选版本、决定是否交付。

[DSH 插件、离线验证与项目助手](docs/unified-runtime.zh-CN.md) · [3.0 工作流与验证](docs/devbaton-v3.zh-CN.md) · [快速开始](#快速开始) · [选择工作方式](#选择工作方式) · [接入业务仓库](docs/guide.zh-CN.md#接入业务仓库) · [测试与验收](docs/guide.zh-CN.md#测试与验收) · [常见问题](docs/guide.zh-CN.md#常见问题)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/devbaton-dark.png">
  <img src="docs/images/devbaton.png" alt="DevBaton · 项目和任务总览">
</picture>

## 快速开始

准备 Node.js 24、npm 和 Git。需要跑 Web 验收或 SVG 截图时，完成安装后执行 `npx playwright-core install chromium-headless-shell`。macOS 默认只用独立无头内核，避免 Dock 反复闪现浏览器图标。在本地执行以下命令。

```sh
git clone https://github.com/rainlotus97/DevBaton.git
cd DevBaton
npm run setup
```

Windows 双击 `DevBaton.vbs`，macOS 双击 `DevBaton.command`，也可使用上面的命令。安装器准备依赖、启动工作台，并尝试注册 Codex MCP 与安装随附技能。保留客户端配置请用 `npm run setup -- --no-codex`。在 **更多 → 安装与接入** 完成目录绑定和可选的 GitHub 授权。详见[首次安装与 SVG 规则](docs/first-run.zh-CN.md)。

日常使用可运行 `npm run open -- -full` 打开[完整工作台](http://127.0.0.1:47653/)。

### 一个工作台，任意项目

第一次打开时选择项目，或点 **＋ 新建项目**。工作台在当前浏览器内按项目清单记住选择。下次直接回到该项目的任务看板，点 **全部记录** 搜索历史。切换项目、添加或删除项目时才需要点左上角的项目名。**更多** 收纳命令指南、目录绑定和回收站。浏览器的选择不会改动 Agent 的目录绑定。

1. **＋ 新建** → **新建任务** 或 **从需求开始**。保存后回到交付工作台。
2. **[任务编排](http://127.0.0.1:47653/?view=plan)** → 勾选任务 → **复制编排指令**。粘贴到已绑定该项目的 Agent 对话，确认依赖、分工和用例。复制指令只准备讨论。
3. 已有执行计划时，选 **编排与派发**。在 **编辑任务** 里指定开发执行器、前置任务和允许修改的路径。选择自动、等我放行、预约或本次跳过。保存草案 → 校验并预览 → 确认并执行。
4. 到 **[测试中心](http://127.0.0.1:47653/?view=tests)** 查看用例和证据。到 **任务编排 → 进度与接管** 打开运行记录，暂停后续派发、调整排期或更换执行器。

从首页或 **任务编排** 打开[软件工厂](http://127.0.0.1:47653/?view=factory)。也可以输入 `$devbaton-factory` 或运行 `npm run open -- -factory`。有匹配的项目时直接进入，没匹配时可以选择在线项目或体验演示。切换项目只影响工作台，不修改 Agent 的目录绑定。工厂默认深色，右上角可切换浅色或跟随系统，会记住选择。

点 **待我处理** 找到暂停原因，点任务卡查看执行轨迹、测试证据、视觉差异与交付记录。空列自动收起，点 **显示五列** 可查看完整流程。点验收状态或窗口标题可展开查看，点 **查看截图** 加载图片，按 **Esc** 返回。展开运行的任一窗口，点 **复制核验指令** 并粘贴到 Codex，即可按项目、运行和候选版本只读核对验收结果。底部窗口会跟随选中的需求进入草案和交付。**动效演示** 只使用模拟数据。

[自动合入条件](delivery/release.md)要求同一个候选版本同时通过 TDD 和视觉差异验收。开启自动合入后，新交付计划会在开发前运行基线用例。至少一项断言须真实失败，开发后同一套用例须全部通过。每个要求验收的状态和主题都需要独立的视觉检查与认可的基准图。切换面板外观、查看普通返修截图或沿用旧记录均不能代替验收。合入仍需单独确认当前 PR。

在[设计资源](http://127.0.0.1:47653/?view=assets)粘贴 SVG 或点 **导入 SVG**。勾选后点 **用于任务** 或 **用于需求**。项目菜单里的 **删除** 会要求确认。可通过 **回收站 → 恢复** 找回。删除会暂停目录绑定，保留源码、任务和设计稿，已启动的运行仍会继续。

- 在 Codex 输入 `$devbaton-`（中间没有空格）查看独立技能，选 `$devbaton-full` 打开首页，输入 `$devbaton-help` 查看[双语命令](http://127.0.0.1:47653/?view=help)。也可用 `npm run open -- -full` 和 `npm run open -- -help`。
- [UI 测试导出](http://127.0.0.1:47653/?view=testui)把同一套基于控件 ID 的用例转换成 Swift、Kotlin 或现有执行器可用的 JSON。[格式和验证边界](delivery/export-ui.md)。
- 从 UIForge 升级时保留现有目录、清单和隐藏状态。重新执行 `npm run mcp:install` 并刷新客户端。旧版技能已移除。

## 选择工作方式

| 目标 | 从这里开始 | 接下来做什么 |
| --- | --- | --- |
| 单项改动、修复 Bug 或技术工作 | `npm run open -- -task` | 写一句目标或选择设计稿，按需补充复现步骤和预期结果。 |
| 从需求文档做完整功能 | `npm run open -- -brief` | 上传文档，保存需求版本，讨论需求拆解、任务依赖和验收用例。 |
| 查看业务项目进度 | `npm run open -- workflow` | 进入当前目录关联的交付后台，测试、排期、接管或验收。 |
| 管理项目 | `npm run open -- -full` | 整理收集组、进入交付工作台，或调整[目录绑定](http://127.0.0.1:47653/?settings=bindings)。 |

**一次小改动，只建一条任务。** 在首页选「＋ 新建 → 新建任务 → 保存任务」，在配对面板选「保存任务并交接」，获得任务编号，后续进展、返修和验收结果留在同一条记录里。「只讨论，不保存」仅临时交接。两种操作都不会自动开工。[查看三个使用示例](docs/guide.zh-CN.md#单任务)。

> [!IMPORTANT]
> 专注面板以执行 npm 命令的目录为准。首次打开尚未注册的目录可能新建同名设计项目。设计项目支持收图、讨论和任务跟踪。需要自动开发时，请先[接入业务仓库](docs/guide.zh-CN.md#接入业务仓库)。

## 在 Agent 对话中使用

```sh
npm run mcp:install
npm run mcp:doctor
```

安装命令会重启桌面服务，在检测到的 Codex CLI 中注册 **devbaton**。完成后重新连接客户端。其他支持 Streamable HTTP 的客户端可填写 `http://127.0.0.1:47653/mcp`。

能发现[仓库技能](.agents/skills/devbaton/SKILL.md)的客户端可以输入 `$devbaton-task`。选稿后点「保存任务并交接」，再发送 `$devbaton-read`。也可以直接说：

> 在右侧打开当前目录的 DevBaton。这次只做一个组件，先整理状态和可观察的测试用例，等我确认再开工。

[浏览器扩展](extensions/svg-inbox)收集 SVG，[完整工作台](http://127.0.0.1:47653/)管理设计与项目，MCP 供 Agent 调用。三者共用本机 **47653** 服务。各后台的作用见[入口说明](docs/guide.zh-CN.md#入口说明)。

## 控制模型消耗

工作台的项目助手会先显示本地参考。只有主动发送给主 Agent 才会发起问答。任务编排中点开开发、测试或评审节点，展开“查看每次调用”，可以核对输入、缓存读取和输出。缓存读取已计入输入。工作台提示词以字节计量，CLI 自带上下文和工具往返还会产生额外用量。

在“项目设置”中可开启“Codex 单文件精简开发”，对应项目配置 `usage.compactEdits: true`。默认关闭。开启后，符合条件的首次开发会把获批的单个源码文件（最多 12 KiB）交给模型一次生成修改。请先确认代码可以发送给所选模型。找不到唯一原文、改动重叠或文件发生变化时暂停核对。多文件、组件、返修和需要额外材料的任务走常规开发会话。检查、独立评审和人工验收仍按项目配置执行。

## 开发与验证

```sh
npm test
npm run verify:desktop
npm run verify:workspace
```

如需验证真实 CLI，可在已登录 Codex 的环境运行 `node delivery/examples/verify-live-board.cjs --codex`。该命令会产生模型用量，在临时 Git 仓库中校验需求草案、从看板启动开发、执行双客户端测试及独立 QA 和评审。结果停在人工验收。控制台打印临时目录，包含截图和运行记录，不会推送远端。

- [完整使用指南](docs/guide.zh-CN.md)覆盖安装、单任务、需求规划、分工、测试、接管和草稿 PR。
- [Web 配置](delivery/examples/web.local.yaml)和 [OpenHarmony 配置](delivery/examples/project.example.yaml)需要替换为业务仓库的路径和命令。
- [工程参考](delivery/README.md)包含工作流实现、配置限制及进阶命令。
- [CI 工作流](.github/workflows/acceptance.yml)在隔离环境中运行验收检查。

用 `npm stop` 停止 Web 演练，用 `npm run desktop:stop` 停止桌面服务。项目资料保留。只接入可信的本机仓库和命令。

### 选择协作方式

- **只用开发规则**。将 [devbaton-rules](skills/devbaton-rules/SKILL.md) 所在目录连同 scripts 和 references 安装到客户端技能目录。可离线准备任务说明，不需要启动服务。它不会代替工作台执行权限检查或出具验收记录。
- **工作台主导**。在项目设置的「Agent 与模型」选择主 Agent。项目助手的常见指引在本地完成，只有明确发送问题才使用模型。进入「任务编排 → 新需求讨论」，保存资料后可交给桌面端，也可直接选择「保存并请主 Agent 规划」。规划可用内置 Pi 或已配置的 CLI，按提供方实际返回显示文本和工具状态，部分执行器只返回最终答复。刷新可重连讨论，停止只作用于对应轮次。核对提案、采纳、校验并批准，在任务看板点击已就绪的手动任务。固定脚本复跑不需要调用模型。
- **桌面协同**。仍可复制讨论指令，让桌面会话补充决策。模型、草案版本、任务和源码按项目区分。已开始的运行沿用批准时的设置。

#### 在工作台使用内置 Pi

运行 `npm run setup -- --no-codex` 安装含 Pi Agent Core 的工作台，可跳过 Codex 接入。给工作台和执行服务所在进程配置所选服务的环境变量，DeepSeek 用 `DEEPSEEK_API_KEY`，OpenAI 用 `OPENAI_API_KEY`，Anthropic 用 `ANTHROPIC_API_KEY`。已有服务需重启才能读取新变量。密钥不要写入项目文件。打开「Agent 与模型」，勾选「改用内置 Pi 作为主 Agent」，选服务和模型后保存。检测只检查变量是否存在，首次发送才验证授权和额度。

Pi 在服务内运行，没有终端或任意文件访问权。提问和相关项目摘要会发给所选模型服务，规划还会发送需求、资料预览和按需读取的选定片段。只在允许发送这些内容的项目启用。需要澄清时点「只澄清需求」，它不会生成任务。Pi 出错时不会自动切回 CLI。默认由各角色现有执行器继续开发、独立 QA 和评审。

- 已安装 CLI 的用户可直接选择主 Agent。需要统一分工时，点击「开发、测试和评审沿用此 CLI 与模型」，检查预览后保存。保留独立角色和会话，既有运行的配置保持冻结。Pi 不读取 CLI 的私有登录信息。DSH 用户可复用已导出给工作台服务的 DeepSeek API Key。
- 「项目助手 → 项目记忆与派发权限」仅在 Pi 下显示。保存的文字可按需发给模型，清空后保存即可移除。派发建议默认关闭。打开后，可要求助手查询看板并建议启动任务。核对项目、执行角色和整组任务后点击确认。权限、模型或排期变化时重新询问。
- 「同一连接承担独立单文件开发」让 Pi 在新会话内仅提出补丁。工作台校验并写入。仅限已批准、独立、无其他引用的已跟踪源码文件，不超过 12 KiB。跨文件任务或返修请改派常规开发执行器。取消勾选可恢复原有开发设置。
- 「更多 → 项目用量」按本地服务日期、环节和模型汇总已上报 Token。用方向键或鼠标查看每日明细。无法恢复日期的旧记录只计入累计。助手和规划保留用量计数，不在计量表保存问答。任务统计来自现存运行记录，清除运行也会移除对应统计。模型未报告时显示缺报。
- 隔离验证可运行 `node delivery/examples/verify-live-board.cjs --codex --pi --confirm`。追加 `--pi-dev` 可改用 Pi 实现单文件任务。仅使用合成项目和临时仓库，会消耗 DeepSeek 和 Codex 用量，停在人工验收。

真实隔离验证可运行 `node delivery/examples/verify-live-board.cjs --codex --pi`，会用 DeepSeek 规划示例需求并调用 Codex 开发、QA 和评审，产生费用，停在人工终验。

纯终端流程使用同一服务与审批。以下命令中的大写标识须替换为上一步的实际值。discuss 会调用规划模型，未指定 --agent 时使用项目首选项。

```sh
node delivery/cli.cjs up -c project.yaml
node delivery/cli.cjs discuss brief.md -c project.yaml
node delivery/cli.cjs discuss reply.md --brief BRIEF_ID -c project.yaml
node delivery/cli.cjs adopt BRIEF_ID VERSION -c project.yaml
node delivery/cli.cjs plan DRAFT_ID -c project.yaml
node delivery/cli.cjs start DRAFT_ID -c project.yaml
node delivery/cli.cjs board -c project.yaml
node delivery/cli.cjs board RUN_ID TASK_ID -c project.yaml
node delivery/cli.cjs board RUN_ID TASK_ID --revision REVISION -c project.yaml
node delivery/cli.cjs watch RUN_ID -c project.yaml
```

仅手动任务需要 board 放行。第一次指定任务时返回待确认的版本，核对联动任务组后再带版本启动。计划中的 paths 表示写入范围，readPaths 最多指定 16 个已提交的只读源码文件。源码索引只提供定位线索，包含部分语言符号、同名测试及直接相对导入。目录、大文件和动态依赖需要在实际工作区补查。不要把密钥放进需求、项目用例或仓库。

项目用例在创建讨论时固定。主 Agent 可用 projectCaseId 复用步骤与预期，之后修改用例库不会悄悄改动原方案。按业务行为列出 risks，可选 persistence、conflict、permission、boundary、recovery。声明的风险缺少验证时先补全再采纳，文字推测的风险只提示。覆盖检查按脚本结构发现缺口，不证明功能通过。功能执行、独立 QA 和评审的结论以对应提交的证据为准。
