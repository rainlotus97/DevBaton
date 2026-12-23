# 功能复跑、视觉检查与长稳测试

## 现在怎么用

想验证已保存的步骤，进入 **测试中心 → 运行当前提交测试**。它对执行仓库的当前 HEAD 跑草案相关检查，不包含未提交改动。要复现旧问题，在原来标有 **仅自动检查** 的记录中选择 **补测当前提交**，核对候选提交。工作流不派发 QA Agent 或评审，但项目构建脚本仍会执行。真正的交付运行补测会更新验收证据，计划要求 QA 或独立评审时可能重新调用模型。不要用旧通过记录代替新一轮验证。

从仓库根目录运行内置 Web 示例，用 `npm run verify:cases`。它只测试隔离的告警设置应用。测试项目需指定 `npm run verify:cases -- --config "$PROJECT_CONFIG"`，配置中的 `caseLibrary.path` 指向目标仓库已提交的 JSON，另需配置受信任的启动命令、服务地址或设备。结果目录见 `reports/page-cases/results.json` 的 `evidenceDirectory`。页面用例不能注入脚本或启动命令。

- [目前可执行的工作台 JSON](examples/workbench-page-cases.json) 针对中文隔离工作台、全新配置、只读预览和初始菜单关闭。它检查指南标题、两项默认值和 SVG 规则入口。不要将默认关闭当作已有用户项目的预期。
- [告警设置示例](../delivery/examples/demo/page-cases.json) 覆盖保存重载、并发冲突和存储值。含重置接口和写入，仅用于示例环境。
- [执行协议](../delivery/blackbox.cjs) 与 [用例来源校验](../delivery/page-cases.cjs) 复用同一校验器。每例 1 到 150 步，库不超过 512 KiB。当前平台为 web 或 arkui。步骤可写 target 和 assertText 等别名。checkbox 用 checked，输入框用 value，正文用 text。等待具体结果，超时返回最后观测。Web scroll 当前仅上下滚动，滚动后要验证目标或位置。

## 从需求到可重复执行的脚本

本节是扩展设计。当前 v1 只接收展开的用例。建议保留 JSON 作为执行依据，用 Excel 展示 IR、SR、用例编号、前置、步骤、期望和每次结果。避免同时维护一套自然语言和一套独立的自动化预期。

1. 需求拆分时为每项验收条件标出观测点。比如“保存成功并持久化”需要本次保存反馈、重载后的值。如果只写“弹窗可见”，程序不会理解“包含三项配置”。对缺失的观测点提示待补全。
2. 维护业务对象、公共操作、数据和用例。先查本地已有流程，再给模型缺失片段。公共操作可以复用打开设置、切换账号和准备数据。保留目标用例的业务断言，避免公共流程修改后悄悄降低标准。参考 [Maestro 子流程](https://docs.maestro.dev/api-reference/commands/runflow) 和 [pytest 参数化](https://docs.pytest.org/en/stable/how-to/parametrize.html)。
3. 执行前展开参数和目标映射，拒绝循环引用、未知变量、超限步骤、缺失驱动和无效动作。保留展开步骤到原始用例和公共流程的映射。冻结用例、流程、数据集、驱动版本、平台目标和视觉基准摘要。改预期需重新确认。
4. 复跑从前置状态开始。单测独立准备数据，失败定位可从经过校验的检查点开始。无法核对账号、导航、数据版本和候选提交时重建前置。冷启动复现应从头执行。只运行失败片段的结果仅作诊断。
5. 已有步骤直接执行。当前技术栈是 Node 和 Playwright，项目无需再装 Python。若团队使用 Python，支持读取同一展开协议并通过一致性测试即可。

示例作者格式，仅用于说明编译。当前产品导入请使用上方已展开的 JSON。

```json
{
  "flows": {
    "openFromMore": [
      {"action":"click","target":"workspace.more"},
      {"action":"click","target":"$entry"},
      {"action":"assertVisible","target":"$panel"}
    ]
  },
  "cases": [{
    "id":"open-guide",
    "expected":"在更多菜单打开安装与接入",
    "use":"openFromMore",
    "args":{"entry":"setup.open","panel":"setup.panel"},
    "then":[{"action":"assertText","target":"setup.heading","expected":"安装与接入"}]
  }]
}
```

## 跨平台如何观察同一个业务对象

同一逻辑名如 alarm.save 映射到各端稳定定位。按页面、弹窗、业务主键限定实例，再要求唯一、可见、可操作。定位成功后核对控件类型和业务上下文。动作后读取新快照，验证变化及关联数据。禁用态断言不要求可点击。不要凭列表位置、随机生成的设计层编号或坐标选择最相似的控件。

| 平台 | 定位和观测 |
|---|---|
| Web，现有 | 用 [Playwright locator](https://playwright.dev/docs/locators) 按 data-testid 查找。DevBaton 自定义下拉将可见按钮标为原 ID 加 .trigger，底层 select 保留原 ID。隐藏字段不能充当可见证据。|
| OpenHarmony，现有 | [ArkXTest](https://gitee.com/openharmony/testfwk_arkxtest/blob/master/README_en.md) 对应 [本地驱动](../delivery/uitest.cjs)，按目标应用读新树，查 id 或 key。点击时取控件范围，事后重新取树。|
| Android，待接入 | [UI Automator](https://developer.android.com/training/testing/other-components/ui-automator) 使用资源 ID。Compose 在对应子树配置 [testTagsAsResourceId](https://developer.android.com/develop/ui/compose/testing/interoperability)。|
| iOS，待接入 | 暴露 [accessibilityIdentifier](https://developer.apple.com/documentation/uikit/uiaccessibilityidentification/accessibilityidentifier)，通过 [XCUIElement](https://developer.apple.com/documentation/xcuiautomation/xcuielement) 读取状态、作用域和可交互性。|

设备树没有 Canvas 内部曲线或自绘仪表时，提供可访问语义、数据探针和稳定绘图区。两组固定输入同时核对数值、单位与对应区域图形变化。视觉变化本身不能证明数据正确。

## 哪些异常应当拦截

| 信号 | 处理 |
|---|---|
| 目标不存在、重复、弹窗未打开、挂在隐藏原生控件上 | 保存当前路由、目标数量、附近控件、最后观测和截图。先查映射及前置。不能确定时进入调查。|
| 操作成功，状态错误、数据未持久化、错误对象被修改 | 功能失败，保留期望和实测。建议使用与本次操作绑定的响应、版本递增或重启回读，避免旧提示误通过。|
| 字体加载、动画、尺寸或主题不一致 | 先核对比较条件。等稳定后按已批准的组件栅格、关键区域和阈值比较。内部裁切和遮挡独立检查。|
| 文案正确但位置、对比度、图形错误 | 视觉单独失败。保留原图、实测、热力图、区域差异与比较器版本。功能通过不能覆盖它。|
| 非预期崩溃、卡死、页面异常、关键请求失败 | 建议按应用、操作时间窗、请求和业务预期关联。当前 Web 路径只记录部分错误事件，不能保证自动拦截。预期冲突的 409 还需验证错误码和原数据未变。|
| 确有设备或权限限制 | 保留环境证明。无截图但有可靠的新控件断言和操作日志，可按项目策略判功能通过并标明限制，视觉记 BLOCK。截图采集器错误不能按权限豁免。未执行和证据无效均不可通过。|

当前 Web 的 response 步骤主动请求接口，不能证明点击产生了某个请求。建议新增独立的被动监听断言，在动作前注册，按路径、方法和业务关联字段等待。不要为取证重复发起写请求。等待参考 [Playwright 自动等待](https://playwright.dev/docs/actionability) 和 [重试断言](https://playwright.dev/docs/test-assertions)。

**固定文案**直接用 DOM 或控件树比较。**动态内容**优先固定时钟和数据，其次用独立预期，例如已知数量加一、金额按分计算、保存版本递增、订单号与本次创建结果一致。正则只证实格式。范围、关联、变量及时间容差等通用断言需要扩展 v1。只有图像文字才考虑本机局部 [OCR](https://github.com/PaddlePaddle/PaddleOCR)，保留截图区域和置信度，关键金额、编号低置信度送核对。

[截图回放](../web/src/components/StepTimeline.tsx) 用控件边界叠加矩形和中心点。Web 的自动滚动、弹窗切换或复用邻近帧可能导致示意位置不同于实际事件。需要精确取证时建议记录事件时刻的视口坐标、滚动量、DPR 和动作前图，分开标注动作目标和结果帧。

## 持续运行与 Token 预算

建议把循环放在执行器外层，先过单次冒烟。保留同一应用进程和账号，交替输入，确保每轮确实发生变化。独立设置冷启动组。重载页面能验证持久化，但无法覆盖单页面长时间不刷新的堆积问题，需另设不重载组。参考 [Maestro repeat](https://docs.maestro.dev/api-reference/commands/repeat) 和 [k6 长稳测试](https://grafana.com/docs/k6/latest/testing-guides/test-types/soak-testing/)。服务负载和真机交互分别测量。

建议初始设置为每轮断言，首轮、末轮、失败和状态首次出现时截图，每五轮同状态视觉抽查。长跑按需提高抽检密度，标注抽检覆盖。输出重现种子、每轮版本、耗时分位数、重启次数、进程内存趋势、设备温度和磁盘余量。监控进程独立于页面，丢心跳、崩溃、数据破坏、空间不足或达到时限就停止并留证。设置最大次数和最大时长，提前退出不得算足时通过。现有 Web 启动进程超时 600 秒，页面 CI 超时 480 秒，直接扩大 steps 无法实现数小时长稳。

默认不向模型提交通过截图或完整控件树。MCP 返回结论、用例、步骤、期望、实测、指纹和工件引用。仅首次未分类的指纹按预算请求一次诊断，先给局部树和脱敏日志，必要时再给局部图。同提交同根因复测一次仍无结论则暂停，不允许自动降低标准。参考 [Playwright CLI](https://github.com/microsoft/playwright-cli) 和 [MCP 本地处理](https://www.anthropic.com/engineering/code-execution-with-mcp)。

建议分开记录执行器 CPU 时间、截图存储字节、MCP 传输量、模型调用次数和供应商报告的输入输出 Token。没有账单时标为未知。缓存已编译步骤和静态资源，复跑生成新证据。按权限隔离附件和日志，保留与验收关联的失败证据。
