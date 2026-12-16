# DevBaton 3.0 工作流与验证

## 多平台验收

输入 `$devbaton-verify` 并说明要验证的项目、功能和平台，或在工作台「更多 → 命令指南」中复制专用入口。`$devbaton-test` 仍只打开测试中心。运行命令前确认目标构建与测试数据。

| 入口 | 验证范围 |
|---|---|
| [devbaton-web](../skills/devbaton-web/SKILL.md) | 浏览器操作、状态断言和视觉对比。用例执行目录由 reports/page-cases/results.json 的 evidenceDirectory 指定，包含每例步骤、日志和帧。 |
| [devbaton-board](../skills/devbaton-board/SKILL.md) | OpenHarmony 及 HarmonyOS 的设备操作、签名包核对与截图降级 |
| [devbaton-mobile](../skills/devbaton-mobile/SKILL.md) | Android、iOS 用例导出和项目原生测试接入，需在目标设备或模拟器执行后判定 |
| [devbaton-qt](../skills/devbaton-qt/SKILL.md) | Qt Widgets、QML 项目已有测试宿主的执行与证据核验 |

测试记录按候选版本、用例和平台分开。独立验证不会替代工作台的人工验收。

## 本地开始

在完整工作台中用「更多 → 新建项目」或[直接打开新建项目](http://127.0.0.1:47653/?view=new-project)。选择项目后可[查看存储管理](http://127.0.0.1:47653/?view=storage)。候选预览中的示例记录与真实项目隔离，预览期间创建的临时项目将在服务停止后清除。

1. 在仓库根目录运行 `npm ci` 和 `npm run desktop`，打开[工作台](http://127.0.0.1:47653/)。已有注册可用 `npm run mcp:doctor` 检查。需要配置 Codex 时运行 `npm run mcp:install`。它注册本地 MCP，并为 Codex 安装 [阶段及验收技能](../skills/)，保留同名自定义版本。已有需求、规划、测试等快捷入口在 [.agents/skills](../.agents/skills/)。
2. 在[连接项目](guide.zh-CN.md#接入业务仓库)时核对绑定路径、分支和提交。运行器只会验证其绑定仓库内的候选提交。同名副本、工作区未提交改动和运行中的服务代码可能各不相同。
3. 自动接入的新项目使用 v3。旧项目先在「任务编排 → 项目设置」预览预设、规则及差异。保存到绑定仓库后，等运行器空闲再重启项目服务，重新校验草案。仅刷新页面不会重新加载执行器配置。已有运行持有配置快照，设置变化会阻止沿用旧批准。
4. 在桌面 Agent 讨论需求，在「新需求讨论」上传文档并搜索勾选设计稿，选择页面、组件或复用用途。用户确认组合后再采纳计划。工作台负责选资料、排期、查看证据和终验。排期可选自动、等我放行或跳过，不能跳过已选任务的必要依赖。
5. 当前会话模式只在执行器声明支持时展示。v3 每次只接一项，提交候选后由 Runner 调用已配置检查。多项工作用独立派发，串行依赖交接提交和任务上下文。MCP 能约束受管操作和验收，无法拦截外部客户端绕过 MCP 的本地编辑。兼容模式中的手工会话仅可本地验收。

## 项目配置

轻量 `light`、标准 `standard`、高保真 `fidelity` 和设备 `device` 共用 [.devbaton/config.yaml 解析器](../delivery/workflow-config.cjs)。最小配置只需前两行。预设调整时保留显式覆盖项。项目设置可预览生效值、导入导出 YAML、恢复默认值和编辑审核规范。

```yaml
version: 3
preset: standard
workflow:
  execution: hybrid
  concurrency: 2
  componentFirst: true
design:
  budget: {summaryTokens: 600, componentTokens: 1500}
testing:
  functional: {enabled: true}
  visual:
    enabled: true
    engine: pixelmatch
    designDiffPercent: 4
    criticalDiffPercent: 2
    regressionDiffPercent: 0.5
  evidence:
    screenshots: checkpoints
    recording: off
    screenshotUnavailable: allow_verified_controls
repair: {enabled: true, environmentRetries: 1, sameDefectRepairs: 1, maxRounds: 2}
review: {enabled: true, projectRules: .devbaton/rules.md}
usage: {enabled: true, runTokens: 100000, warnAtPercent: 80}
```

`runTokens` 是可选的单次运行提醒预算，到线提醒且不停止执行。账本区分实际报告、部分报告和未知。费用按模型费率估算。项目归档只汇总上报过的运行，近七天按运行更新时间筛选。用量开关控制设计读取计数和预算提醒。既有执行记录仍保留。

项目预设控制已安装且适用的检查。构建、安装、测试命令、基准文件、设备及密钥由本地服务配置管理。配置中的静态检查值优先于通用阈值。需要针对已注册的视觉检查定制布局时，在上例的 `testing.visual` 下添加以下字段。未知检查、越界区域和试图替换原图的覆盖项会被拒绝。

```yaml
overrides:
  alarm_selected:
    layout: {mode: proportional, designSize: [820, 320], viewport: [410, 160]}
    regions:
      - {id: save, x: 660, y: 240, width: 128, height: 48, maxDiffPercent: 1}
```

## 从设计到组件

- MCP 用 `design_catalog` 查找稿件，`design_context` 获取摘要和引用。沿返回的版本及 sourceId 调用 `read_reference`。用 `detail: region` 或 `crop` 携带 node 读取局部，`delta` 携带 compareSourceId 查看两个已绑定版本的变化，`metrics` 查看实际读取字节数。只有显式指定 `ir`、`svg`、`starter` 才取相应详细内容，长文本按 next 分页。
- 先核实文字、尺寸、颜色和原稿，再看推断的布局、复用模板、复杂图形和语义。转曲数值或单位不明确时用局部图核实。图表的数据与交互需写入需求和用例，分别以不同输入验证。直出 HTML 只供参考。
- 在任务编辑中设定「独立组件」和「业务集成」，在集成项勾选组件前置任务。JSON 中使用 `stage: component` 或 `stage: integration`，后者用 `dependsOn` 和 `componentsFrom` 关联组件。组件的独立视觉及交互检查通过后再集成，集成结果需重测。
- [组件宿主说明](../delivery/examples/component-lab/README.md)包含 Web 七状态和 OpenHarmony 测试 Ability。每个视觉状态使用独立检查、状态标识和获批基准。固定栅格等比缩放保留原图及变换参数。结构、全局差异和局部差异分别判定。使用同一引擎、版本和平台比较历史结果。

## 黑盒证据与交付

使用 `click`、`fill`、`scroll`、`back`、`relaunch` 操作真实应用，以 `visible`、`text`、`value`、`checked`、`enabled`、`selected` 验证操作后的控件。具体平台限制见[用例校验器](../delivery/blackbox.cjs)。Web 用例示例见[执行测试](../tests/steps-v3.test.js)。先确保控件 ID 稳定、唯一，最后一次操作后必须有页面断言。录屏关闭。回放使用截图、步骤、时间、日志及目标边界。

| 观测 | 结果及处理 |
|---|---|
| 设备明确拒绝截图，操作、最新控件树、断言和日志完整 | 允许功能通过并标注缺图。视觉用例记有证据的 BLOCK |
| 文件传输失败、损坏、控件不唯一或观测过期 | 调查采集或定位，禁止按权限不足豁免 |
| 机测失败或未执行 | 不得用手工 PASS 替代。XLSX 仅合并同一草案版本的结果 |
| 其余必跑项通过，仅有可核验的环境阻塞 | 终验人一次明确豁免后可按策略提审，补测前禁止自动合入 |
| 同一问题返修后复现 | 按指纹暂停，检查测试脚本、环境和基准。保留原期望和基准 |

未接托管时使用本地交付。GitHub 浏览器授权需要启用[设备授权](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow)的应用，在本地项目服务设置 `DEVBATON_GITHUB_CLIENT_ID` 或 `githubDeviceClientId`，配置仓库并使用 `local:publish`。默认申请 `public_repo`，私有库需本地明确配置 `githubDeviceScope: repo`。令牌仅在该服务进程内使用，重启后需重新授权。Git 推送仍依赖本机 Git 凭据或 SSH。独立发布服务需配置其授权密钥。内网可保留本地交付或已有托管适配，禁止把凭据放进共享 YAML。

## 复核与范围

```sh
npm run typecheck:web
npm run build:web
npm test
node fixtures/design-v3/benchmark.cjs
node delivery/examples/component-lab/build-lab.cjs
npm run verify:workbench
```

最后两条分别依赖本地 API 18 工具链、已运行的中文工作台和 Chrome。工作台脚本默认选 devbaton，可设 `DEVBATON_VERIFY_PROJECT` 指向带可校验草案和标准预设的测试项目。只预览并取消设置，截图写入被 Git 忽略的 `output/playwright/`。截图和日志可能包含业务数据。

[设计基线](../fixtures/design-v3/README.md)收录四份原稿和 30 份合成设计。人工标注集、真实开发板权限与设备交互、实网授权和多平台合入需另行验收。现有真机路径主要覆盖 Web 和 OpenHarmony，其他平台的代码导出与适配接口不能视作已完成设备验证。

## 设计兼容与视觉复核

SVG 处理按浏览器绘制语义执行。跨来源输入通过局部 use 和 xlink 引用、内联样式和 CSS 类、混合 tspan、嵌套变换、渐变、裁剪和遮罩测试。symbol 按自身 viewBox 和 preserveAspectRatio 布局。原图在展开引用前截图。后绘制的不透明矩形完全覆盖早期内容时，IR 在 meta.occluded 保存图层与覆盖关系，避免 OCR 把底层标签归给弹窗。遮罩、透明表面和不共用的裁剪会保留不确定内容。转曲单行走本地识别，最多采样 64 条，优先分配部分名额给覆盖层。数字与单位仍需核对原图。

标准和设备预设使用全局 4%、关键区域 2%。高保真为 1% 和 0.5%，同平台回归默认 0.5% 和 0.2%。已有显式阈值保持生效。历史热力图按各自算法版本展示。

文字占比较高的区域可显式绑定一个已确认文字节点。在受信的视觉检查中声明 `bindings: {saveCaption: save.label}`，区域配置示例如下。

```yaml
regions:
  - {id: save, x: 660, y: 240, width: 128, height: 48, textNodeId: saveCaption}
```

只有 Pixelmatch 的设计检查允许这项复核。结构及状态需先通过，指定节点要唯一可见，文案与获批 IR 完全一致，位置偏差不超过 2 个设计单位，且原始区域差异不超过 6%。仅在文字框和区域的交集检查两张图中相邻一物理像素内能双向匹配的颜色。全局判定、原始图、热力图和差异计数均保留。设置区域 maxDiffPercent、关键阈值低于 2%、未确认 OCR、无绑定、同平台回归时均使用原始差异。像素单独失败会优先核对基准，不会直接派给开发。真实字体、阴影、设备色域仍需在目标环境校验。

## 真机验收

使用 [devbaton-board](../skills/devbaton-board/SKILL.md) 的 JSON 示例。先运行 `npm run verify:board -- output/board/local.json`，预检只读取设备上的目标 HAP 进行 SHA-256 比对。已授权操作测试应用后追加 `--run`，可查看独立的 `output/board/run-*/results.json`、每例步骤、日志与截图。命令不会安装、清除或上传应用。适用于 hdc 能读回标准 public 安装路径的 OpenHarmony 板。设备不允许读取包时走项目受信的构建安装链路。独立验证不签发工作流终验凭据。

## 官方 AGY CLI

在本机终端运行 `agy` 完成交互登录。打开「更多 → Agent 与模型」，单独获取 AGY CLI 目录。规划、开发、QA、评审都可选作主执行器或备用执行器。使用桌面接力的角色需要勾选「使用 CLI 替代项目接力」。保留桌面接力时，对话模型由客户端决定。自动注册 MCP 的安装命令仍面向 Codex。

切换执行器会分别保留本次编辑的模型。成功查询的型号和推理选项按项目暂存于当前标签页，同一标签页在 30 分钟内刷新可恢复。缓存中不存账号、密钥或接口信息。查询失败会保留已有选项并注明来源。选择以 `-low`、`-medium`、`-high` 结尾的 AGY 型号时，推理强度跟随型号。保存后同一项目的工作台会同步更新。已有未保存编辑的窗口会提示冲突。新配置影响后续 CLI 规划轮次和新运行，已经开工的任务保留原设置。分工区展示配置，实际调用及备用切换以任务记录为准。

适配器使用[官方无头模式](https://antigravity.google/docs/cli/headless/)和[命令行参数](https://antigravity.google/docs/cli/reference/)，每轮发送一条标准输入。开发使用沙箱和 `accept-edits`。规划、QA、评审使用独立的 `plan` 会话，不传开发会话号。计划模式本身不能保证文件系统只读。QA 和评审还会核对候选提交及工作区。仅接收一次成功终态，结构化输出优先。AGY 1.1.22 中 `--disable-slash-commands` 与 `--mode plan` 冲突，该开关仅用于开发。

不支持转发自定义 AGY 命令、代取凭据或直接模型反代。请按 [Antigravity 服务条款](https://antigravity.google/terms/) 和所在组织的数据要求决定是否启用。官方 CLI 仍可能向外部服务发送任务内容，内网项目应选择获准的执行器。

## 项目维护

- 任务编排的「项目设置」和「更多」都可打开「Agent 与模型」。每个执行器独立查询目录，保留其他执行器的结果和手填模型。目录可能包含账号别名或未验证的本地设置。检测成功只说明可以列出选项。
- 在用户自己的终端运行 `codex login`、`claude auth login` 或 `agy` 完成交互授权。Codex 和 Claude 支持读取本机 CLI 配置的 API 地址及凭据，第三方端点须受信且与该 CLI 协议兼容。工作台不保存密钥。AGY 使用官方 CLI 的 stream-json 标准输入，不能同时传入占用提示位置的 --print。
- 需要确认真实调用与返修复用时，显式运行 `npm run verify:headless -- codex`，也可指定 `claude` 或 `agy-cli`。每次最多请求两轮，可能计费。脚本在空临时仓库生成随机短码，第二轮只要求重复上轮短码，同时校验会话号和文本。日志仅返回通过状态、错误分类和每次 CLI 报告的用量。部分 CLI 会返回累计值，勿直接把两轮相加。
- 开发返修仅在原任务、同一执行器和兼容的工作区内复用。接管和变基使用新上下文。需求、QA 和审核隔离。并行仅用于依赖已满足的原子任务，优先用确定性脚本，默认不启用额外的多 Agent 讨论。
- 新执行器先在本地受信配置验证无头输入、终态输出、错误码、超时和会话恢复。自定义开发命令可通过 `resumeArgs` 中的 `{session}` 绑定任务会话。内置模型目录的适配器在 `delivery/model-catalog.cjs` 注册，角色权限和调用适配分别在 model-policy 和 worker 中配置。前端不能传入任意可执行命令。
- 「更多 → 存储管理」按项目查看数据库和工件占用。先清空可重建的设计编译索引，重新预览后再删除已超过 24 小时且无引用的工件。移除设计稿仍在设计资源页操作。项目回收站保留原始文件，清理不会清空业务历史。运行中、待终验、共享目录或预览发生变化时禁止删除。
- 华为设备的本地验收配置设为 `"system":"harmonyos"`，受信的项目配置设为 `arkui.system: harmonyos`。由用户准备签名 HAP 和调试授权。其余步骤参考 [设备验收 Skill](../skills/devbaton-board/SKILL.md)。实机能力逐台确认。
