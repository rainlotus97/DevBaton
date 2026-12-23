# 设计理解回归

在仓库根目录运行 `node fixtures/design-v3/benchmark.cjs`。输出 JSON 到标准输出。校对报告、浏览器和系统环境后，再决定是否更新 `baseline.json`。命令不会覆盖基线。

- `labels.cjs` 是 30 份合成 SVG 与独立预期值。来源标记模拟 MasterGo、蓝湖、Figma。控制项按每份样例能否找到目标类型计数。转曲样例验证是否标记待确认，不评估 OCR 字符准确率。产品真实设计的人工标注仍需单独收集。
- `labels` 采用 `[命中数, 预期数]`。出现文字、来源、控件或复杂区域识别偏差时，脚本输出 `issues` 并返回非零退出码。
- `fixtures` 为原有四份 SVG 的 SHA-256、规范 IR 与原稿 PNG 摘要。系统字体、OCR 引擎、操作系统、浏览器版本可能改变 IR 或 PNG，跨环境先复核差异。
- `referenceHtml` 独立记录直出 HTML 的几何符合率（百分数）、原 PNG 比较器的像素匹配比例（0 到 1）、多尺寸适配、文本压力及状态检查。不能将这些几何和压力结果替代业务组件的视觉验收或真实功能测试。
- `*Bytes` 记录 UTF-8 字节数，`*Estimate` 记录对压缩 JSON 使用同一启发式算法的文本预算估计。它们均无法证明服务商实际 Token 开销。整份根区域的 `componentEstimate` 可能超过单页预算，读取时沿 `next` 继续。开发时优先定位具体组件节点。

## 项目开关

`.devbaton/config.yaml` 中的 `design.preprocess` 可配置 `stripComments`（默认开）、`snapToGrid`（默认关）和 `ocr`（默认开）。这些步骤只对原稿截图后的派生内容生效。更改配置后重新导入生成新快照。历史需求仍指向原先冻结的快照。离线验证调用 `verifySvgFixtureWithPlaywright(browser, name, svg, design)` 时传入同一份生效的 `design` 配置。

## 桌面端按需读取

`design_context` 返回每份已绑定设计的摘要与 `designUsage`。以当前 `projectId`、`briefId`、`version`、`sourceId` 调用 `read_reference`。无 `detail` 时兼容原有节点索引。可选参数如下。

| detail | 其他参数 | 返回 |
| --- | --- | --- |
| summary | | 设计事实和布局、控件推断 |
| region | node | 组件坐标、样式表、语义置信度、待确认项及局部图读取提示 |
| crop | node | 原始 PNG 无损裁剪，缺原稿时直接报错 |
| delta | compareSourceId | 相对同一需求内另一份已绑定设计的新增、删除和变化节点 |
| ir / svg / starter | | 分页读取原始 IR、SVG 或参考代码 |
| metrics | | 当前需求的读取次数、文本与图片字节数和投影缓存命中数 |

`region` 的 `originalBox` 是原稿坐标，`xywh` 是区域内相对位置和尺寸。重复项的 `variants` 按 `index` 插入模板副本，`changes` 逐项应用 `[属性路径数组, 新值]`，省略新值代表删除。控件动作与图表类型需要结合原稿和需求确认。
