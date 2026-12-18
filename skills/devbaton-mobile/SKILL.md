---
name: devbaton-mobile
description: DevBaton 的 Android UI Automator 与 iOS XCUITest 验收。将批准的移动端用例导出为测试源文件，接入已有测试目标，核验真实设备或模拟器结果。
---

确认应用包、候选构建、设备和已批准测试数据。以下命令在 DevBaton 目录运行。CASES 指向用例 JSON，OUT 为新建的本地输出目录。输入示例见 delivery/examples/ui-cases.json。仅执行目标平台分支。

- Android 使用 `npm run --silent export:ui -- --target android --input "$CASES" --out "$OUT/DevBatonUITests.kt"`。加入应用的 androidTest 源集。核对资源 ID 或对 UI Automator 暴露的 Compose 标签。用 adb devices 核对授权状态，限定目标设备，按项目的 instrumentation 测试任务运行生成的类。保存测试 XML、步骤截图和限定到目标应用的日志。
- iOS 使用 `npm run --silent export:ui -- --target ios --input "$CASES" --out "$OUT/DevBatonUITests.swift"`。加入项目的 UI Test target。控件绑定 accessibilityIdentifier。核对 scheme、destination 和用户提供的签名，用项目现有 xcodebuild test 命令，指定唯一的 -resultBundlePath，保留 xcresult 和步骤附件。

导出支持 click、visible、text、relaunch。遇到输入、滚动等不支持步骤时保留完整预期，使用项目原生适配补齐。对照真实产品检查动作之后的唯一控件、状态与重启持久性。区分模拟器、真机及导出结果。没有设备执行记录时标记 NOT_RUN，不把源码生成或语法检查记为功能通过。未获授权不覆盖应用、不修改签名或清空设备数据。
