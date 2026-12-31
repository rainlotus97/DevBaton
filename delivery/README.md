# DevBaton 单入口交付

[English guide](../docs/guide.md) · [中文使用指南](../docs/guide.zh-CN.md) · [完整工作台](http://127.0.0.1:47653/)

运行 `npm run open -- -full` 进入交付工作台。选「新建任务」（`-task`）处理单项改动，选「从需求开始」（`-brief`）规划多项工作。设计稿在「设计资源」中整理，功能用例在「测试中心」中运行。详见[单任务与履历](../docs/guide.zh-CN.md#单任务)。

对话中确认需求和拆分，后台执行开发、集成、测试及独立评审。评审通过后默认停在「待人工验收」。可以预览、退回、保留本地提交，或在已配置 GitHub 的项目上明确选择创建 Draft PR。

## 多项目接入

一台机器运行一个收集服务。桌面客户端统一连接 `http://127.0.0.1:47653/mcp`。桌面 MCP 和对话侧栏只看到当前目录的项目。扩展和完整版保留跨项目管理。没有安装客户端时，打开完整版查看在线项目。运行 `desk -- open_workspace` 会尝试绑定当前目录。

`npm run desktop` 会让当前用户之前启动的 DevBaton 收集服务退出，再在同一端口启动。不同工作目录共用用户主目录下的 `.uiforge/desktop/` 运行记录。若其他程序占用该端口，启动会报错并保留原程序，端口不会递增。切换清单前请完成临时交接，服务重启会清空未读取的面板选择，已归档的稿件和需求仍保存在各自的项目中。

默认[项目清单](examples/desktop.projects.json)中，`web` 对应 `npm start` 的告警演练，`ohos` 对应 `npm run start:ohos` 的离线试点。离线的项目无法投递。试点不提供真机验收结论。

接入自己的仓库时，先按[业务项目配置](#接入自己的项目)启动工作流。每个项目使用独立的 Git 仓库、状态目录和工作流端口。业务配置的 `port` 要和实际监听端口一致。将项目清单保存到本地，例如 `.delivery-state/projects.json`。其中的配置路径相对于清单文件。

```json
{
  "projects": [
    {"id":"shop","label":"商城 Web","config":"../config/shop.yaml"},
    {"id":"mobile","label":"商城 OpenHarmony","config":"../config/mobile.yaml"}
  ]
}
```

切换清单时重启本地服务。所有客户端共用固定 HTTP 端点，无需把清单路径写入客户端。

```sh
npm run desktop -- --registry .delivery-state/projects.json
npm run mcp:doctor
```

可用 `UIFORGE_PROJECTS` 指定默认清单。项目别名应保持稳定。工作流会检查仓库、状态目录、平台和项目名生成的绑定值，端口错配时拒绝操作。收集服务只监听本机 47653，桌面工具不搜索旧的跨项目共享归档。网页加工台仍可使用旧归档。MCP 入口和浏览器扩展的收集接口分开，扩展不能直接操作工作流。服务面向可信的本机单用户，项目隔离不提供多用户访问控制。

### 移动目录

1. 移动 DevBaton 前，在原目录运行 `npm run desktop:stop`。如果业务工作流文件也要搬迁，先停止对应的空闲工作流。保留状态、制品和仓库。
2. 默认的独立收集项目保存在 `.delivery-state/desktop/designs`。自定义清单的收集项目保存在清单旁边的 `.uiforge-inbox/<清单文件名>`。移动时带上这些隐藏目录，保留清单文件名。独立收集项目的身份与安装路径无关。
3. 在新目录运行 `npm run desktop` 和 `npm run mcp:doctor`。自定义清单按上面的命令传入。MCP 地址保持不变。浏览器加载的未打包扩展仍依赖扩展自身目录，建议将扩展放在稳定位置。
4. 若业务仓库也更换路径，需另行核对工作流配置、Git 远端、制品及审批绑定。切勿将不同仓库的状态目录互换。已配置的业务工作流与默认演练都不会自动改写自己的绝对路径。

### 目录绑定

- 每个新对话及切换目录后，用本次对话的绝对目录调用 `open_workspace`，后续工具传本次返回的 `projectId`。只查询时传 `lookupOnly: true`。终端助手默认取启动目录。浏览器选择记录在当前页面地址中。
- 子目录继承最近的显式绑定或已注册工作流仓库。嵌套 Git 仓库、不同工作树、同名目录和同远端的不同克隆分别处理。请在[目录绑定](http://127.0.0.1:47653/?settings=bindings)修改持久关联。改绑后旧面板失效，点刷新重新选择，或从目录重新打开。
- 若目录未绑定且没有匹配的工作流，首次从已有收集链接进入会关联该设计项目，否则创建同名设计项目。设计项目支持收图和对话整理。需要落地到代码仓库时，在完整版选稿并交给已接入的工作流。改绑不会复制或迁移设计稿。
- Antigravity 可复用同一 MCP 连接。菜单打开时若没有当前目录，侧栏只列出可选项目。点击「切换项目」只影响这个面板，刷新重新核对绑定。不要将一个对话的选择编号用于另一个对话。工作流面板显示最多三条待验收或需接管的摘要，其他任务可通过 `workflow` 的 `list_runs` 查看。

### 在当前对话选稿

在 Codex 里说「用右侧面板打开 DevBaton 的告警改版组」。支持内嵌 MCP 卡片的宿主可调用 `open_workspace({directory})`。只有文本工具的宿主可打开返回的 `url`，在用户明确交接后用同次返回的 `selectionId` 调用 `read_selection`。从扩展点「整理」打开的普通网页没有绑定会话，可复制引用指令，或把页面地址交给 Agent。

如果当前对话尚未加载工具，让 Agent 在 DevBaton 目录执行第一条命令，并在当前 Codex 右侧打开返回的完整 `url`。参数也可换成扩展复制的本机选图页链接。命令只提取项目和分组，始终连接固定服务。选图、填备注、点「交给当前对话」后，回到原对话说「读取右侧选择」，Agent 再执行第二条。

```sh
npm run --silent desk -- panel '{"collection":"告警改版"}'
npm run --silent desk -- read_selection
```

Codex 有会话标识时自动匹配。其他终端执行第二条时追加 `'{"selectionId":"打开面板时返回的编号"}'`。请勿公开带编号的链接。服务在内存中保留每个面板最后一次交接，最多 128 条，24 小时后过期。仅选稿时交接编号、用途和备注。选择「保存需求并交接」会先在目标工作流保存需求，再交接需求编号和版本。两种操作都不会自动派发任务。

### 终端直接组合

在本地 Agent 可以调用 shell 的情况下，可直接使用 `call`。先看组内编号，再一次性固定整组设计和文档。最后一条示例会新建需求，按实际需要执行。

```sh
node delivery/desktop.cjs call open_workspace
node delivery/desktop.cjs call design_catalog '{"projectId":"web","collection":"告警改版"}'
node delivery/desktop.cjs call compose_brief '{"projectId":"web","collection":"告警改版"}' --document ./需求.md
```

`--document` 可重复，支持 PDF、DOCX、Markdown 和 UTF-8 文本，合计最多 15 MiB。文件路径只在 CLI 端读取。收集 SVG 每张最多 16 MiB、展开节点不超过 5 万。收集和预览只读写 SVG，首次引用或查询 IR 才触发转换。转换仍限单边 8192 像素、总计 1600 万像素、5000 个节点。选图支持 `designs:[{id,use}]` 或整个 `collection`，资料合计最多 64 份。按项目、组、名称与 SVG 内容去重。原图、按需转换的制品和原始文档保存在项目制品目录。

| 请求 | 对话中的行为 |
| --- | --- |
| `open_workspace` 与 `design_catalog` | 打开当前目录的卡片。按 `query` 搜稿，`briefQuery` 搜需求。HTTP 会话后续操作可省略 `projectId`。 |
| `task` | 单任务支持 create、list、get、update；已接入仓库的任务可用 draft 关联单任务草案。不会自动开工。 |
| `find_reference` | 搜索设计、IR 节点、已有文档、用例和任务。选中项的 `ref` 可放入 `references`，IR 搜索的 `parent` 取设计的 `ref`。 |
| `design_manage` | 用 `ids` 批量归组、移除或单张改名。移除不影响已有需求快照。 |
| `compose_brief` | 仅完整版或离线管理命令可以跨项目导入。独立收集项目需传入目标工作流 `targetProjectId`，只复制选中的稿件。固定原始资料，返回 `briefId` 和版本。续接时跳过这步。 |
| `design_context` 与 `read_reference` | 先读摘要、最近八条消息、已确认决定和待确认问题。按需分页读 IR、文档、历史或计划行。 |
| `design_turn` 与 `propose_plan` | 追加用户意见、参考资料或 Agent 提案。用最新版本写回，否则拒绝。只在用户明确确认时更新完整 `decisions` 列表。优先提交 `changes` 修改行。 |
| `adopt_plan` 与 `workflow` | 采纳后保存版本化草案。对所需 `action` 加 `describe:true` 查询输入格式。确认计划后启动，平时用 `run_brief` 看进度。 |

在 `npm run verify:desktop` 中，Chromium 会加载真实选择卡、扩展弹窗和模拟聊天宿主。独立后端测试 `node --test tests/delivery-desktop.test.js` 使用临时的两个 Git 项目，覆盖跨客户端引用、接续、采纳及隔离。

## 完整网页工作台

先启动桌面服务，使用默认项目清单运行 `npm start`，打开[本机工作台](http://127.0.0.1:47653/?view=plan&projectId=web)。端口冲突可用 `npm start -- --port 4280`。入口和操作表见[使用指南](../README.md)。

- 组件加工台位于同源 `/studio/`，默认共用 `~/.ui-forge/store`，可用 `UI_FORGE_STORE_DIR` 隔离。交付固定使用导入时的组件快照。换图时请解除关联再选择。
- 演练的仓库、草案、运行、证据和模拟 PR 保存在 `.delivery-state/workbench`。设置 `UI_FORGE_DEMO_DIR` 可另建演练。受控脚本仅实现预置示例。
- 测试页按已保存的草案校验已提交的 HEAD。创建 PR 请回到完整交付记录。切换客户端时，复制对应草案或运行的接管信息。

## 规划与执行器

完整网页工作台中的「复制给 Agent」会生成一段带讨论编号、版本和 MCP 地址的请求。主动选择本机 CLI 后，工作台按轮调用规划执行器。请先确认该模型可以处理这些资料。本机 CLI 使用单独的临时资料目录和只读或计划模式，收到基线文件列表、静态控件 ID、已配置用例库摘要和材料索引。自定义命令必须由项目方信任并自行落实只读限制。本地保存的资料会一直保留在项目状态和制品目录。

项目 YAML 可以增加以下可选配置。将角色项合并到原有 agents，保留已有的 QA 和评审。模型及费用由实际 CLI 配置决定。

```yaml
planningAgent: architect
planningRules: 沿用已有导航和状态管理。业务页使用项目现有组件。
agents:
  architect: { role: planner, provider: codex, args: [--skip-git-repo-check] }
  ui: { role: developer, provider: claude, planningHint: 独立组件与展示页 }
  core: { role: developer, provider: codex, planningHint: 数据一致性与最终接线 }
```

- **Agent 判断**　先澄清影响范围的问题。按可验收的结果划分 Story，识别状态变体、已有实现与需要独立展示的组件。选择 task.agent，省略时使用 defaultAgent。需要单独接线代码时，安排 kind 为 assembly 的任务并列出 dependsOn。最后由运行器统一合并。页面与组件分别拥有自己的写入范围。
- **程序校验**　原件、设计 IR 节点、任务依赖、写入路径、用例归属、操作后断言及角色冲突。规划只提出开发执行器，QA 和评审由配置约束。设计稿节点 ID 用于关联设计，黑盒步骤用真实的 data-testid 或 ArkUI .id()。新控件需要在实现阶段补齐。
- **控制输入**　planningRules 最多取 600 个字符，每个开发执行器的 planningHint 最多 120 字符。根据平台及路径补充 ArkTS、TypeScript、Vue、JSX 等短提示。规划发送最近 8 条消息和文档节选，长计划只给索引。用例可用 libraryId 引用固定版本，程序补齐步骤和来源。后续提交 changes，仅替换指定 ID 的完整行，删除用 remove 为 true 的行。小任务合并由规划者判断，系统不估算供应商实时余额。

MCP 客户端用 create_brief 固定 input.note、files 和 designs，或者传入 input.draftId 与 version 从既有计划开始。每组原始文件合计至多 15 MiB，PDF 支持至多 300 页的文字层，DOCX 提取正文，扫描件请先转文字。文档用 name 加 text 或 base64，设计用 bundleId、itemId 及可选 use。

用 brief_context 读取 briefId 和 version 对应的摘要，按 more 指向的 read_brief_source 或 read_brief_section 分页。用户在桌面直接回复时，先用 brief_turn 追加决定并取得新版本。通过 answer_brief 写回 reply.message 和可选 plan 或 changes，建议 compact 为 true。用户采纳后才调用 adopt_plan。独立测试使用 test_draft 加 taskId，不启动开发或发布。

在桌面对话中可让 Agent 调用 `search_brief_resources`，传 query 与 kind。assets 搜索设计与文档，work 搜索任务和用例，ir 还要传 parent 为对应设计的 ref。既有讨论需传 briefId 和 version 才能查对应资源。把结果里的 ref 原样放进 create_brief 的 input.references 或 brief_turn 的 references，保留返回的版本与摘要。brief_context 提供本轮引用对应的 references 下标，按需取 more，避免把整棵 IR 复制到聊天中。

网页通过同源 `/brief-events` 接收规划执行器实际发出的事件。流中刷新会重新获取当前片段。仅保留最终答复及有限的工具摘要。桌面 MCP 通过 brief_turn 与 answer_brief 共享需求决定和答复，独立聊天不会自动出现。运行 `npm run verify:discussion` 可在隔离仓库验证组合输入、分段回显、刷新恢复和跨讨论停止。

运行 `npm run verify:planning`，在临时项目中验证文档、归档、MCP 提案、二次修订和真实浏览器单任务验收。提案由固定测试数据提供，不消耗模型额度。

## 可选的仅本地试点

安装 Node.js 24 和 Git，在仓库根目录执行以下命令。

```sh
npm ci
npx playwright-core install chromium-headless-shell
npm run delivery:pilot -- --port 4280
```

打开开工单，选择「校验并预览」和「确认并执行」。开发与评审默认由脚本模拟，Git、浏览器、接口与返修实际运行。验收时使用两个页面，B 修改并保存后，A 保存应提示冲突并保留选择，刷新后显示 B 的值。可按用例退回或保留本地提交。

试用真实模型时追加 `--agent codex`，先完成 CLI 登录。确认开工后才调用模型。工作台及测试端口默认占用 4180、4181。终端会打印配置路径和停止命令，关闭终端后后台继续运行。

## 接入自己的项目

复制 [Web 本地清单](examples/web.local.yaml) 或 [ArkUI 清单](examples/project.example.yaml)，将 repo 指向业务 Git 仓库。每个项目使用独立 state 和 port。使用 `npm start -- -c project.yaml` 会自动检查并启动或复用后台。下方是可单独执行的诊断与管理命令。工作区从已提交的 baseSha 创建，不含原仓库未提交的文件和 node_modules。依赖安装、构建以及验收命令应能在干净工作区执行。清单中的命令会在本机运行，请只使用可信项目和配置。

```sh
npm run delivery -- doctor -c project.yaml
npm run delivery -- up -c project.yaml
npm run delivery -- status -c project.yaml
npm run delivery -- watch RUN_ID -c project.yaml
npm run delivery -- down -c project.yaml
```

- `up` 复用同一配置的后台进程。只监听本机的 workflow 端口，内部直接复用各阶段工具和本地 DevBaton 组件库，忽略独立部署的 stages 地址。需要单独调试时使用文末的分进程方式。用 `serve` 替代 up 可前台运行。
- `doctor` 检查仓库、已配置执行器、浏览器或设备等环境条件。模型登录、签名、业务依赖和远端权限仍需实际验证。更改配置后使用原配置停止再启动。旧运行配置不匹配会挂起，需恢复原配置或重新规划。升级前已开始且没有计划摘要的旧运行不会自动发布。
- `watch` 持续打印发生变化的运行摘要，遇到手动放行、待验收、暂停或完成时退出。服务日志在 state/manager.log。关闭聊天不影响独立进程。down 会中断正在运行的工作，并保留记录。重启后检查状态，挂起任务可重试或指定接力。
- `profile: local` 不需要 GitHub。集成候选写入业务仓库的 `refs/delivery/<runId>/<sha>`，可用 `git show <sha>` 查看，不切换原工作区，不自动合并。工作树和工件会保留，试点重置只重建预览进程与工作区，不清空外部数据库。
- `profile: delivery` 提供本地和 Draft PR 两种验收决定。远端目标分支必须仍指向 baseSha。服务会复核批准轮次、仓库、分支、候选、证据和决策。已有同名分支包含其他改动会暂停，不覆盖已有 PR 正文。发布失败保留现场，核对后手动恢复。目标前移需新建计划。
- `profile: candidate` 只验证指定提交，不调用开发和发布。每个运行固定一个平台。

要从 Web 本地清单切换到 GitHub 发布，可在新项目清单中替换下列配置。先确认真实的仓库与分支，选择独立的状态目录及端口，启动前设置 DELIVERY_GITHUB_TOKEN 和 DELIVERY_PUBLISH_SECRET，确保 Git 能向 origin 推送。敏感值应从本机环境注入，不要写入草案、清单或聊天。部署后新建交付，之前的本地运行仍保留原来的发布权限。

```yaml
profile: delivery
target: main
github:
  repository: owner/repository
  target: main
  remote: origin
```

## 分工与会话

- `defaultAgent` 和 `fallbackAgents` 负责开发。将 `qa` 加入 `requiredChecks` 并设置 `qaAgent`，机器检查通过后由 QA 复核黑盒证据。`reviewAgent` 独立审查候选代码、行为和质量指标。
- 同一供应商可定义多个具名配置，开发、QA、评审须分开。可用 `role` 限定为 `developer`、`qa` 或 `review`。QA 和评审每次用新的只读会话，自定义命令须声明 `readOnly: true`。手动改派也不能跨角色复用同一配置。
- 开发首轮只收任务相关契约。返修沿用工作树，运行、任务、修订、输入提交和执行器配置一致且有可用会话时才续接，增量发送失败与复现步骤。切换执行器用新会话和简短交接。自定义开发命令需配置含 `{session}` 的 `resumeArgs` 才支持续接。
- `context.promptBytes` 记录提示的 UTF-8 字节数。申请续接看 `resumeRequested`，执行器回报相同会话 ID 才记 `resumed`。结果有 `usage.input_tokens` 和 `usage.output_tokens` 时，`context.tokens` 另列执行器报告的用量和可用的缓存计数。各供应商缓存统计口径不同，费用以账单为准。

## 任务排期和授权

- 任务的 `execution` 默认自动。可设 `{"mode":"manual"}`、`{"mode":"scheduled","notBefore":"2027-01-05T14:00:00+08:00"}` 或 `{"mode":"skip"}`。未选项保留在草案，前置依赖、共享行为和用例须一起考虑。
- 用 `schedule_task({runId, unitId, mode:"auto"})` 放行未派发的开发任务。定时任务到点后仍需后台在线、依赖完成且预算充足。仅等待放行或到点时暂停计时。
- 遇到 `QUOTA`，开发按已批准的备选顺序接力。无可用备选时，待额度恢复后调用 `resume_run`，或逐项 `reassign` 后再恢复。额度状态按本次运行记录。
- 默认停在人工验收。业务清单要允许自动建草稿，先设 `github.autoDraftPR: true`，再在每次校验前勾选并单独确认仓库、分支与本次范围。MCP 用 `validate_draft({draft, autoDraftPR:true})`，确认后 `approve_and_start` 的 `autoDraftPR` 还要传这次返回的 planHash。只在候选证据完整、评审通过、目标分支未移位时推送并创建 Draft PR。人工复核留在 PR，绝不自动合并。自动发布执行的是本地项目清单里的检查，远端 Actions 状态单独在 GitHub 查看。

## 页面用例与持续集成

在「需求计划」从用例库导入并保存。校验会复核来源、步骤和预期，修改前先解除关联。库只提供声明式步骤，服务、设备和构建命令来自可信清单。

控件提示可在清单配置 `testIds: { files: [src/page.html] }`。编辑器从 HEAD 提取静态 ID。MCP 看到 `project_info.hasTestIds` 时可用 `get_test_ids({baseSha})` 查询指定提交。提示可能遗漏动态控件，唯一性与可见性以运行结果为准。

**每条 functional 用例在最后一次改变页面或数据的操作后，都要断言可见控件。** 例如点击保存、刷新，再检查状态文字。验收核对用例 ID、步骤数、断言数、轨迹引用以及末次断言的控件、预期和实测值。接口响应、编译或命令报告只能作为补充。

```yaml
# 本仓库以草案的 baseSha 为准
caseLibrary:
  path: acceptance/page-cases.json
  # 以下字段用于外部 GitHub 仓库，commit 须为完整的固定提交
  # repository: owner/qa-cases
  # commit: '0123456789abcdef0123456789abcdef01234567'
  # tokenEnv: READONLY_CASES_TOKEN
```

- [Web 示例](examples/demo/page-cases.json)使用 `data-testid`，断言选 `text`、`value` 或 `visible`。同源 `response` 可辅助验证，PATCH 后须再次断言页面。使用隔离测试数据。
- [ArkUI 示例](examples/arkui-pilot/test/page-cases.json)的 `testId` 对应组件 `.id()`。支持 `click`、`relaunch`、`visible` 和 `text`。设备不可用时保留未执行状态。
- Web 验收优先使用 Playwright 的独立无头内核。运行 `npx playwright-core install chromium-headless-shell` 安装当前版本。macOS 缺少内核时会提示安装，Windows 和 Linux 还会尝试 Edge、Chrome。显式配置 `checks.functional.browserExecutable` 时只启动指定程序，指定 macOS 桌面浏览器可能显示 Dock 图标。单独运行的 `npm run verify:installed-inbox` 需要加载真实扩展，仍会启动 Chrome。
- `npm run verify:cases` 实际启动示范 Web 应用，用 Chromium 跑两条页面用例。示范应用启用了版本检查，工作台初始演练故意关闭，用于展示失败与修复。结果和失败截图在 `reports/page-cases`。
- `npm run verify:cases -- -c project.yaml` 使用业务仓库已提交的 HEAD、配置中的用例库和 functional 执行器，仅跑页面套件。无设备的 ArkUI 验收返回非零退出码。建议在隔离、可信的测试环境使用，测试报告可能包含页面数据。
- [Actions 工作流](../.github/workflows/acceptance.yml)响应 PR 或手动运行，默认检查本仓库的 Web 示例、单元测试和工作台交互。使用[GitHub Contents API](https://docs.github.com/en/rest/repos/contents#get-repository-content)读取固定版本，并按 [Playwright CI 指南](https://playwright.dev/docs/ci-intro)安装浏览器。实际项目需要改用自己的清单和已检出的代码。带设备的验收只在配有 SDK、签名与指定目标的可信执行机上运行，不让外部 PR 直接使用这些资源。

## 质量检查

将以下项目加到 requiredChecks 和 checks。完整开发在派发前对基线执行，候选提交再执行一次。失败、超限、报告缺失或指标无效会阻断流程。配置了独立 review 时也核对两次证据。只测 HEAD 时执行一次。

```yaml
requiredChecks: [standards, performance, memory, build, functional, review]
checks:
  standards: { mode: quality, kind: standards, command: [npm, run, lint] }
  performance: { mode: quality, kind: performance, command: [node, test/bench.cjs, '{output}'], report: metrics.json, maxDurationMs: 3000 }
  memory: { mode: quality, kind: memory, command: [node, test/bench.cjs, '{output}'], report: metrics.json, maxRssMiB: 192 }
  # 同一 checks 下保留业务的 build 和 functional
```

阈值只是示例。每条测量命令在各自的输出目录写 `{"durationMs":120,"peakRssMiB":70}`。演练测量 100 次配置检查和 Node 脚本编译，数据只描述这一工作负载。实际项目应按业务流程设置启动、操作、持续内存和规范检查，设备性能必须从目标环境采集。

## OpenHarmony 离线与设备验收

本仓库示例使用 [OpenHarmony 5.1.0 API 18](https://github.com/openharmony/docs/blob/master/zh-cn/release-notes/OpenHarmony-v5.1.0-release.md)。`npm run start:ohos` 首次将示例初始化为 `.delivery-state/openharmony/project` 下独立的 Git 仓库，以后复用该副本和草案。直接改工作区须先提交到该示例仓库，再新建当前版本的计划。原始模板变化不会覆盖已初始化的副本。

1. **没有设备**。本机试点在 macOS 默认查找 `/Applications/DevEco-Studio.app/Contents` 和 `~/Library/OpenHarmony/Sdk/18`。自定义位置可设置 DELIVERY_DEVECO_HOME、DELIVERY_OHOS_SDK 和 JAVA_HOME。需要可运行的 Hvigor、API 18 工具链、unzip 和系统 time。试点不安装依赖或使用个人签名。离线验证命令检查实际未签名 HAP 的清单、字节码、页面及资源，另核对工作台是否正确暂停设备验收。命令成功仅代表这些离线检查通过。
2. **自己的工程**。从[项目清单](examples/project.example.yaml)配置 repo、真实构建命令和 HAP 相对路径。无设备时用 `arkui.device: unconfigured`，让 `build: { mode: arkui-build }` 独立运行。可选 `arkui.buildReport: build.json`，构建命令须含 `{output}` 并写入 sha256、size、durationMs 和 peakRssMiB，工作台核对 HAP 后展示这些构建指标。
3. **设备可用后**。准备可安装的签名 HAP，从 `hdc list targets` 显式选择与项目匹配的 OpenHarmony 设备或兼容模拟器，在业务清单填 arkui.device、bundle 和 ability。声明式用例使用 `functional: { mode: arkui, uiTest: true }` 和 caseLibrary。自备命令报告另设辅助检查项。根据 [OpenHarmony UITest 文档](https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/application-test/uitest-guidelines.md)通过 hdc 安装、启动、获取控件树、点击并检查文字。
4. **接管**。如果原先选定的设备临时断线，重连同一设备后复测该候选。变更清单、构建、签名或设备后要重启工作台并重新核对计划。不会自动选其他在线设备。未执行的页面验收始终阻止发布。

### 在 GitHub 上手动运行离线构建

[OpenHarmony 工作流](../.github/workflows/openharmony.yml)只接受手动触发，在默认分支运行。先给可信项目准备隔离的 macOS [自托管执行机](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow)，设置 openharmony-api18 标签，并预装 DevEco Studio、OpenHarmony API 18 和 Chrome。进入 GitHub Actions → OpenHarmony API 18 offline build → Run workflow。工件包含未签名示例和报告，结果摘要明确标记设备页面未测。此任务应独立于设备验收。配好设备后，另在可信机器执行 `npm run verify:cases -- -c project.yaml`，缺设备或用例未通过都将返回失败。

## 单个终端或桌面客户端

使用 `npm run mcp:install` 或手动添加以下固定 URL。需要重连时运行 `npm run mcp:doctor` 验证配置与 HTTP 握手。浏览器直接访问 MCP 地址会收到 405，打开选图页请用 [47653 首页](http://127.0.0.1:47653/)。

```sh
codex mcp add devbaton --url http://127.0.0.1:47653/mcp
```

纯终端下，使用 `npm run delivery -- call create_draft draft-request.json -c project.yaml` 保存包含 draft 字段的 JSON，也可以使用面板或 Agent 创建草案。以下命令中将 DRAFT_ID 和 RUN_ID 换成返回的编号。

```sh
npm run delivery -- plan DRAFT_ID -c project.yaml
npm run delivery -- start DRAFT_ID -c project.yaml
npm run delivery -- watch RUN_ID -c project.yaml
npm run delivery -- preview RUN_ID -c project.yaml
npm run delivery -- accept RUN_ID -c project.yaml
```

start 展示开工单并等待交互式确认。candidate 模式在草案 ID 后追加完整提交 SHA。accept 支持 local、return 和有发布配置时的 draft_pr。底层工具都能用 `call TOOL [参数文件或 -]` 调用。Web 预览复用带 {port} 的检查启动命令，也可单配 preview.start。默认运行 30 分钟，验收或退回时自动关闭。

## MCP 调用约定

下列名称是项目后端和本地 CLI 的底层操作。桌面端通过 `workflow({action,input})` 调用开放的执行操作，需求讨论请使用上文的桌面工具。

1. project_info 读取项目及 HEAD，list_drafts 列出最新版本，get_draft 读取内容。list_components 和 import_component 获取已存组件。保存草案后调用 validate_draft，展示 coverage、任务依赖、必验检查、执行器、预算和目标。批准后用 draftId、version、approval（revision 值）、planHash 调用 approve_and_start。已有候选另传 candidateSha。变更计划须重新确认。
2. `list_runs` 查编号，优先用 `run_brief({runId})` 看进展。排障时再读 `run_status`，按需用 `read_run_artifact` 取证。`pause_run` 暂停新派发，`stop_attempt` 停止单次尝试。默认并发 2、每任务返修 2 次、每次运行 60 次派发和 120 分钟。待验收时暂停计时。预算用尽后需明确授权 `extend_budget` 追加 minutes 和 attempts。
3. awaiting_acceptance 时读 acceptance_packet。start_preview、request_changes、accept_candidate 必须带 runId、candidateSha 和 acceptanceKey。退回另传 caseId 和 feedback。验收另传 action。更改原始需求时回到 update_draft，重新开工。stop_preview 只需 runId。新候选、证据或轮次会使旧决定失效。
4. 临时验证当前提交用 test_draft，传 draftId、version 和 project_info 给出的 baseSha。仅执行 testChecks，不调用开发、QA 或评审 Agent。返回运行的 canRetest 为真时，用 retest_candidate 传 runId、candidateSha。若正在等待验收还要传当前 acceptanceKey。重新验证会关闭旧预览并使旧验收失效，保留历史证据。完整交付复测包含已配置的 QA 和评审，可能产生费用。
5. `npm run verify:workspace` 验证隔离工作台的操作路径，`npm run verify:panel` 检查桌面和窄屏，`npm run verify:delivery` 验证返修、退回、重启和接管。截图在 `reports/delivery-local`。独立的 `npm run verify:web` 只检查 UI 引擎样例。

## 多进程演练与本地模拟 PR

运行 `npm run delivery:demo`，打开打印的链接。临时 Git 仓库、模拟 PR 和受控执行器均在本机，无需模型额度或 GitHub 凭据。对比草案前两版，确认开工后，浏览器会复现双客户端冲突。查看失败截图、返修和复测证据，再决定是否模拟创建 Draft PR。按 Ctrl+C 停止，临时工作区保留。

`npm run delivery:demo -- --auto` 可自动完成这套本地演练。追加 `--port 0` 可分配空闲端口。

## 可选的分进程部署

需要 Node.js 24、Git 和 `npm ci`。将 [装配清单](examples/project.example.yaml) 复制到业务项目或运行配置目录，填入业务 Git 仓库、检查命令和目标分支。清单中的 `repo`、`state`、`artifacts` 和视觉 verifier 路径相对于清单。设置 `state` 可给每次部署指定独立的 SQLite 状态目录。

各命令可以在不同的终端或服务进程执行。只启动要使用的角色即可。

```powershell
node delivery/server.cjs requirements --config project.yaml --port 4181
node delivery/server.cjs implement    --config project.yaml --port 4182
node delivery/server.cjs test         --config project.yaml --port 4183
node delivery/server.cjs review       --config project.yaml --port 4184
node delivery/server.cjs publish      --config project.yaml --port 4185
node delivery/server.cjs workflow     --config project.yaml --port 4180
```

桌面入口为 [47653 首页](http://127.0.0.1:47653/)，MCP 地址为 `http://127.0.0.1:47653/mcp`。项目技能位于 `.agents/skills`。独立的 `stages.ui` 可用 `npm run dev` 启动，请核对组件库一致。

为 workflow 和 publish 设置同一随机 `DELIVERY_PUBLISH_SECRET`，发布进程另需 `DELIVERY_GITHUB_TOKEN` 和 Git 远端凭据。清单目标分支应与 `github.target` 一致。

## 草案和候选验收

草案版本为 `delivery/v1`。必需字段包括 `project`、`platform`、完整 `baseSha`、`behaviors`、`cases`、`tasks`。行为引用 case ID，case 指明 `check`、`expected` 和 `owner`，任务声明行为、文件或目录路径以及 `dependsOn`。接口使用 `api.decision` 和 `operations` 引用草案的 `openapi`。UI 使用 `ui.kind`、路由和可选的 `bindings` 引用已导入的组件实例与 IR 节点。面板草案文本支持与会话共同编辑，保存时用版本控制并发修改。

单独验收已有提交可选 `profile: candidate`。直接调用测试 MCP 的 `start` 时传版本、项目、平台、固定修订哈希、`candidateSha`、`checks` 和已批准的 `cases`，再查 `status`。

- Web 使用 `mode: web`、环回 `origin` 和 `start`。步骤与导航超时默认 5 秒、15 秒，可设 `stepTimeoutMs` 和 `navigationTimeoutMs`。
- ArkUI 页面验收需 `mode: arkui` 和 `uiTest: true`。独立命令检查在 `{output}` 下的 `report` 文件中逐项返回 `{"cases":[{"id":"case-id","status":"PASS"}]}`。
- 视觉检查使用 `mode: visual`。配置 `verifier` 的 CLI 入口与候选中的 `ir`、`truth`，Web 另配置 `html`，ArkUI 复用已部署的候选 HAP。报告和图片以哈希引用保留。必须提供 baseSha，IR 与基准图必须是基线提交中的普通文件，并在任务写入范围外。一个比较可以绑定单个用例。多项用例必须在报告 cases 数组中逐项给出 ID 和状态，缺失项记 NOT_RUN。

## 验证

`npm test` 包含独立需求服务、候选证据门禁、浏览器断言、独立服务串接、额度接力、自动修复与幂等发布测试。自动化使用临时 Git 仓库、真实 Chromium、受控 Agent 适配器和环回 GitHub API 测试服务。 `examples/web-pilot.cjs` 是用于浏览器测试的实际 Web 宿主与接口示例。

`examples/arkui-pilot` 是可独立建 Git 仓库的 ArkUI 试点。将装配清单的 `repo` 指向试点，`project` 改为自己的项目 ID，`github` 按需配置。试点 bundle 为 `com.example.deliverypilot`，要执行的真机用例 ID 为 `save-mode`。

签名设备试点构建需要 `JAVA_HOME` 和 Java 可执行程序、适配 SDK 的 `DELIVERY_HVIGOR_JS`、`DELIVERY_OHOS_SDK`、`OHOS_BASE_SDK_HOME` 与 `DEVECO_SDK_HOME`。若启动 SDK 自带的示例签名，额外指定 `DELIVERY_PILOT_SIGN_STATE` 到仓库外的持久目录、`DELIVERY_PILOT_SDK_SIGN_TOOLS` 到 SDK 的签名工具和示例证书目录，并提供其公开的样例密码 `DELIVERY_PILOT_SDK_SAMPLE_PASSWORD`。此签名脚本的目标固定为试点 bundle，实际业务继续使用自己的签名产物。参考 [OpenHarmony HAP 签名工具](https://github.com/openharmony/developtools_hapsigner/blob/master/README.md)。

可用 `node delivery/call.cjs http://127.0.0.1:4183/mcp start request.json` 在终端独立执行验收，再用 `status` 和 `{"jobId":"…"}` 查询结果。

配置好试点构建与签名变量和 `DELIVERY_HDC_TARGET` 后，运行 `node delivery/examples/verify-arkui-pilot.cjs` 可独立验证正确保存、错误保存以及设备不可用三种结果。脚本重新部署通过的候选，并把结果写入 `reports/arkui-delivery-proof/results.json`。

使用 `node delivery/examples/verify-visual-fixture.cjs <visual-verifier/src/cli.js>` 校准独立视觉服务。脚本用已知像素和几何构造基准，核对正确样本通过及故意移位换色被拦截。
