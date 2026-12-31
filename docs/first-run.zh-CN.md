# 首次安装与可扩展设计验收

## 从源码打开

准备 Node.js 24 及以上版本、npm 和 Git。Web 测试和本地 SVG 试跑优先使用 Playwright 独立无头内核。安装依赖后执行 `npx playwright-core install chromium-headless-shell`，升级 Playwright 后按提示补装匹配版本。macOS 默认不回退到系统浏览器。首次下载依赖使用本机 npm 设置，内网可预先指定镜像或填充缓存。

- Windows 双击根目录的 `DevBaton.vbs`。启动过程隐藏命令窗口，错误见同目录 `DevBaton-install.log`。若组织禁用 Windows Script Host，请在现有终端运行 `npm run setup`。以 .bat 方式启动时 Windows 本身仍可能先显示控制台。
- macOS 双击 `DevBaton.command`。系统若阻止运行，请在已信任的源码目录执行 `npm run setup`。
- Linux 或已有终端运行 `npm run setup`。仅安装本地服务、保留客户端配置用 `npm run setup -- --no-codex`。无图形环境可追加 `--no-open`。

安装器按锁文件检查依赖，启动本机工作台并探测 MCP。默认尝试用 Codex CLI 注册本机 MCP，安装随仓库分发的 skills，保留用户修改过的技能及停用的同名配置。该过程无需模型推理。服务地址固定为 [本机工作台](http://127.0.0.1:47653/?setup=1)，再次进入选 **更多 → 安装与接入**。其他客户端可复制 MCP 地址，按其自身方式添加。桌面客户端可能需要重启才能读取新配置。

### 接入与授权

1. 仅整理需求可点 **新建本地项目**。需要构建和验证时点 **接入 Git 目录**，填写已有提交的仓库根目录绝对路径，点 **接入为执行项目**。只接入信任的目录。自动识别出的 lint、构建或 npm test 不能证明应用行为，开始交付前应核对功能驱动、启动方式、定位 ID、测试数据和设备。
2. 默认本地交付。首次接入带 github.com origin 的新仓库可勾选 **启用 GitHub 提审**。同一仓库已注册时沿用原项目，原先只用于本地交付的配置不会被覆盖。需要升级已有运行器时请在其本机项目清单核对 profile、target 和 github.repository，使用 delivery 配置重启并核对执行环境。
3. 进入 **发布配置** 核对仓库和目标分支。可由管理员预设 DEVBATON_GITHUB_CLIENT_ID，或按页面提示保存启用了 [GitHub Device Flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow) 的公开 OAuth App Client ID。无需在工作台填写 Client Secret、密码或 PAT。仅在信任该应用时点击 **浏览器授权** 并亲自核对授权范围。DevBaton 在运行器内存中按应用和仓库使用本次授权，本地清除会话后，若需撤销 GitHub 侧授权还要在 GitHub 账户中处理。
4. Git 推送继续使用本机 Git 凭据。设备流不能授予账户原本没有的权限，也不能绕过分支保护。其他托管平台沿用各自的发布配置。自动提审和自动合并默认关闭。

## 适配新的设计来源

将 [规则示例](examples/design-adapters.yaml) 中的 design.preprocess.adapters 合入业务仓库的 `.devbaton/config.yaml`。先试跑再更新项目配置，重新加载运行器并重新导入待解析的新稿。已冻结的任务、已确认的设计引用保持原版本。

```sh
npm run design:inspect -- ./card.svg docs/examples/design-adapters.yaml
# 第二次调用用摘要里的真实节点 ID 替换 box_1。若 page.next 非空可将其作为末尾偏移继续读。
npm run design:inspect -- ./card.svg docs/examples/design-adapters.yaml box_1 0
```

- 同一条 match 中的条件需全部满足。优先用稳定的 data-*、role、aria-label、class 属性和文案。attribute 与 equals 成对精确匹配，原图层要有 id 或 data-name 且能映射回 IR。文本和图层还可用 textIncludes、layerIncludes、groupIncludes，忽略大小写。type 与 id 对应 IR 节点。可选 source 用于收窄匹配，来源依赖导入元数据或 SVG 特征，单独指定来源无效。
- 每个项目最多 64 条。kind 可选 button、input、switch、checkbox、slider、tab、chart、gauge、topology、schematic、decoration、custom。component 填项目已有组件名。命中次数和未命中列表用于核对映射。冲突标记 unresolved，OCR 和敏感数值仍需核对。规则只添加推断，不能改原稿、注入脚本、重写基准或改变验收阈值。
- 同一离线解析器生成基准与派生 IR。若私有格式缺少可解析几何、仅剩位图或把文字全部转曲，需要额外的解析或 OCR 实现。此时先查局部原图与需求，禁止猜造数值或直接用图代替业务交互。

## Story 补充设计与验收

对应「首次安装与可扩展设计验收」v1 的 onboarding 行为、local-setup 任务和 open-guide 用例。已采纳的原稿只写了进入面板的路径。以下内容随实现补充，未更改原审批范围。

### 架构与接口

- 安装器 scripts/install.cjs 只负责依赖、本机服务、MCP 探测与桌面连接。工作台通过同源 POST /onboarding 请求 inspect、connect 或 github。检测与客户端注册在子进程执行，页面不能指定可执行文件。GitHub 配置需同时匹配项目和绑定标识。授权的开始、轮询、清除沿用 github_device_auth。
- 解析阶段由 packages/ir2-core/design-adapters.js 校验规则并附加来源和命中报告。缓存键包含规则。优先读取 design_context，超过首屏的仓库路径和控件走 pathsIndex.more、controlsIndex.more。read_reference 按版本读取区域或分页索引，未使用的完整文件无需送入模型。估算文本量、图片和模型实际用量分开记录。
- 需求讨论和交付草案共用文档导出器。每项行为记录 requirement、sources、architecture、flow、flows、codeDesign、edgeCases、api、ui 和 cases。任务记录路径及依赖。功能用例给出前置、动作与可复核结果。待核对项只帮助补全设计。测试中心的机测结论和人工打标分开，按运行、检查和用例定位回放，展开才读附件。

### 流程与异常处理

先讨论并确认需求，再选任务。v3 当前会话只接一个任务，领取后才能登记完成，暂停时不可提交，记录路径和实际候选差异分别检查。所有任务登记完成后显示待提交候选。候选必须在绑定仓库中可验证，后续仍需测试、审核和人工终验。MCP 可以拒绝不合规的状态转换，无法禁止桌面客户端在 MCP 之外直接编辑文件。需要强制隔离时应使用独立执行器和限制写入范围的工作目录。

| 场景 | 前置与操作 | 验收依据 |
|---|---|---|
| open-guide | 已启动，点击 workspace.more、setup.open | setup.panel 可见，列出本机、客户端、工作目录和托管四项 |
| 首次启动或重装 | 缺依赖时安装，重跑，修改一份技能后再次连接 | 第二次复用依赖，用户修改保留，CLI 不可用时可复制地址 |
| GitHub | 新仓库有提交和 GitHub origin，勾选提审并保存公开 ID | 空首页显示发布配置，出现浏览器授权按钮。绑定失效时拒绝写入 |
| 设计冲突 | 同一图层先后用一致与矛盾规则解析 | 基准 PNG 字节一致，不确定语义保留冲突记录 |
| 状态用例 | 关闭开关并断言 checked=false | 用例、XLSX 与回放保留 false，复查新控件树和操作日志 |
| 越界与重复执行 | 提交越界路径，或对完成任务重复领取 | 拒绝更新，不新增执行记录，不通过人工验收 |

通过 npm test 运行回归。使用 node fixtures/design-v3/benchmark.cjs 比较四份已有设计和 30 个合成样例。合成样例不能用来推断各设计网站实际准确率。

## 项目规范与确认

在完整工作台选中已接入的执行项目，打开 **更多 → 项目规范**。Story 详设与黑盒自测用例可分别设置为关闭、由 AI 判断、必须生成。两项默认关闭，基础验收条件仍然有效。

- 小修复可选“由 AI 判断”。拆分时需要说明生成或跳过的依据，提案中可以复核。
- 选择“必须生成”后，Agent 需要在提案中提交对应内容。Story 支持补充项目提示词，模板只影响编写方式。用例按 IR、SR 组织，操作文字与自动化步骤共用同一用例编号。异常要有可定位的错误码或日志。
- 在 **任务编排 → 结构化提案** 预览，下载 Markdown 或 Excel，勾选核对后采纳。再次编辑验收标准须重新确认。Excel 的结果和备注初始留空，自动化执行使用采纳版本中的步骤。已启动的运行保留原快照。
- 在 **SVG 识别规则** 修改项目适配列表，保存前会校验 JSON 和规则字段。空数组恢复内置识别，新导入时生效，历史设计不会被重写。

配置文件为项目内的 `.devbaton/config.yaml`。例如对 Story 按风险选择、对自测用例强制生成可写成下方配置。可参考[首次接入示例](examples/first-run-plan.json)，编号和测试目标按实际需求替换。

```yaml
version: 3
documents:
  story: auto
  cases: required
  storyTemplate: 说明数据边界、目录校验和出错后的恢复方式。
```

## 统一入口与旧任务

日常使用[本机工作台](http://127.0.0.1:47653/)。已注册项目的旧书签会转到对应项目，任务与草案链接保留选择。旧版桌面任务如已在本机 Git 提交且包含每个已记录任务提交，可通过工作流的 `stage_session_local` 提交当前 HEAD 和验证说明。该操作只适用于未提交候选、无发布动作和自动任务的旧版会话。

提交后，运行器按该任务的用例和项目检查配置运行自动检查。结果与证据直接出现在同一任务的「检查与证据」中。失败或证据不完整时，可从「本地人工核验」重新检查当前提交，系统不会自动返修或记为通过。

在「任务编排」点击对应的「去验收 →」即可核对证据、逐项勾选并填写结论。只有自动检查通过才能确认本地归档。此流程不执行独立 QA、评审或发布。
