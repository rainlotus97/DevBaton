# 组件宿主与视觉验收

Web 示例可在本地项目目录运行 `python3 -m http.server 8080 --bind 127.0.0.1` 并打开 [组件状态页](http://127.0.0.1:8080/delivery/examples/component-lab/index.html?state=selected)。内置验收通过 Playwright 在本地加载项目资源，执行验收无需启动这台示例服务器。

宿主支持 default、selected、disabled、loading、empty、error、long_text 七种状态。在项目中，把 `alarm-card.js` 或 `pages/AlarmCard.ets` 的引入改为实际业务组件，状态和固定数据通过组件参数传入。功能用例从默认状态点击关注，再检查选中值。独立视觉检查按状态加载指定数据，不能代替实际点击或数据持久化测试。

## 检查配置

将下段合入项目配置中的 `checks`。基准图与 IR 须在获批基线提交内，置于所有开发任务的修改范围之外。下面的路径、设计节点名、状态和数值是配置示例，须使用对应平台、状态和断点的获批原图与设计数据。每个状态单独定义检查名，并且每个检查关联一个视觉用例。

```yaml
checks:
  alarm_selected:
    mode: visual
    kind: component
    state: selected
    engine: pixelmatch
    ir: baseline/selected.ir.json
    truth: baseline/selected.png
    html: delivery/examples/component-lab/index.html
    testId: alarm.card
    layout:
      mode: proportional
      designSize: [400, 180]
      viewport: [320, 240]
    dpr: 1
    fixedTime: "2026-01-01T00:00:00Z"
    locale: zh-CN
    theme: light
    bindings:
      title: alarm.title
      action: alarm.action
    regions:
      - { id: action, x: 288, y: 122, width: 96, height: 42 }
```

- `kind` 可选 component、integration、regression。回归使用同平台已验收基准。设计还原的默认百分比上限为全局 3%、局部 1%，回归建议 0.5%、0.2%。可按检查设置 `maxDiffPercent`、`criticalDiffPercent` 或局部区域的 `maxDiffPercent`。两种比较器 pixelmatch、legacy 的差异独立标定。
- `bindings` 左边为 IR 节点 ID，右边为真实控件 ID。配置后只对映射的关键节点和根节点核查几何与文字，允许实际业务组件重组装饰层。省略映射时，Web 默认匹配 `data-ir-id`，ArkUI 默认匹配 `ir_<ID>`。Web 的显式控件 ID 通过 `data-testid` 指定。根节点标记 `data-visual-state`，未标记只对应 default。
- `fixed` 以设计逻辑尺寸逐像素比较。`proportional` 根据预设 viewport 与设计大小计算统一缩放系数，Web 只对 `data-visual-host` 包装元素应用等比变换。实际截图保留原始像素，缩放基准后再比较，控件位置逆变换至设计坐标核对。组件边界溢出、内容裁切与重复 ID 均须调查。`fluid` 和 `responsive` 由实际组件适配，按目标尺寸分别建立检查，使用相应宽度的 IR 与基准图。CSS 宽高用逻辑像素，ArkUI 用 vp，DPR 为每逻辑单位的物理像素数。
- Web 通过 URL 的 `state` 参数选择场景，可以配置 `selectStateId` 实际点击切换。页面需自包含本地资源。两次连续采集的控件测量与组件像素相同时才进入比较。取证包括完整视口、组件原像素、原图、等比基准、热力图、控件快照及结构报告。通过与失败都可打开。

## OpenHarmony 测试 Ability

已安装 OpenHarmony API 18 的机器可在仓库根目录运行 `node delivery/examples/component-lab/build-lab.cjs`。脚本在临时目录为现有试点工程加入测试入口，离线编译并核对 HAP 内的页面和 Ability。可追加一个尚不存在的输出文件路径保留未签名 HAP。脚本不签名、不安装。

1. 在调试构建的 `entry/src/main/ets` 下放入 `ComponentLabAbility.ets`、`pages/ComponentLab.ets` 和被测组件。在调试模块的 `module.json5` 中注册 Ability，在 `resources/base/profile/main_pages.json` 的 src 数组加入 `pages/ComponentLab`。测试入口只在测试构建中启用。
2. 将测试项目的 `arkui.ability` 设为 `ComponentLabAbility`，确认候选 HAP 的 bundle 与绑定设备正确。移除上方配置的 html、locale、theme、fixedTime，在开发板设置主题与区域，时间和数据由测试夹具注入。增加 `selectStateId: state.selected`。宿主通过 `.id('visual.' + scene)` 确认当前状态，通过 `.id('alarm.card')` 标记组件范围。
3. `viewport` 设为组件实际可用栅格，示例最大宽 400 vp。测试先基于新控件树选择状态，再采集相邻两帧。设备未提供正确的变换后坐标时须核对设备控件树与原始截图。禁止通过调整真实截图消除布局问题。没有录屏也可以验证。仅在有明确截图权限或能力错误时记有据 BLOCK，其他采集错误不享受豁免。

在根目录执行 `node --test tests/visual-v3.test.js` 验证等比、局部差异、组件状态、真实 Chromium 截图、工作台查看器和模拟 hdc。板端构建与权限仍须在目标设备上验证。
