---
name: devbaton-qt
description: DevBaton 的 Qt Widgets、Qt Quick、QML 桌面程序验收。用项目 Qt Test 或 Qt Quick Test 驱动真实组件，按用例保存交互、断言和窗口截图。
---

从 CMakeLists.txt、项目构建预设和测试目标确定使用 Widgets 还是 QML。核对候选版本、Qt 版本、窗口系统、缩放、字体与测试数据。不要把网页驱动或 ArkUI 步骤直接套到 Qt。

1. 在项目构建环境使用 `ctest --test-dir "$BUILD" -N` 列举测试。核对获批用例与测试名映射。用 `ctest --test-dir "$BUILD" -R "$APPROVED_TESTS" --output-on-failure --output-log "$OUT/ctest.log"` 执行已确认的目标。无匹配或全跳过记 NOT_RUN。未注册 CTest 时采用项目已有 Qt 测试启动命令。
2. Widgets 在真实窗口按 objectName 和作用域查询唯一控件，确认可见和可操作。用 QTest::mouseClick、keyClicks 等触发动作，异步变化用 QTRY_COMPARE 或 QSignalSpy 等待，再断言显示值。用 QWidget::grab 保存关键状态。
3. Qt Quick 用 TestCase 挂载实际组件，通过 findChild 定位 objectName，mouseClick 后用 tryCompare 等待业务属性更新。用 grabImage 留图。组件与整页分开，验证超长文本、边界和输入后的数据变化。
4. 每例保存测试名、动作前后值、截图和输出日志。offscreen 或无界面环境需明确标注，未验证真实显示条件时不得声称真机视觉通过。Qt 走项目自身测试宿主，DevBaton 当前不直接生成 Qt 测试源文件。
