# Export UI tests

[DevBaton](../README.md) · [Example suite](examples/ui-cases.json) · [简体中文](#导出界面测试)

Write the observable behavior once. Choose the target when you export. The exporter needs Node.js 24 and this checkout. It runs without a project binding, device, repository connection or model. **Exporting produces no test verdict.**

## Quick start

Run the following commands from the repository root. Each writes a new file. The exporter refuses to overwrite an existing file.

```sh
npm run export:ui -- --input delivery/examples/ui-cases.json --target ios --out DevBatonUITests.swift
npm run export:ui -- --input delivery/examples/ui-cases.json --target android --out DevBatonUITests.kt
npm run export:ui -- --input delivery/examples/ui-cases.json --target web --out web-page-cases.json
npm run export:ui -- --input delivery/examples/ui-cases.json --target arkui --out arkui-page-cases.json
```

Use `--input -` for standard input. Omit `--out` to print the artifact. When piping output, invoke `node delivery/export-ui.cjs` or `npm run --silent export:ui --` to avoid npm's banner. To embed this in a Node application, call `require('./delivery/export-ui.cjs').exportUI({ target, cases })` for a synchronous `{ filename, mime, source }` result.

## Case contract

```json
{
  "version": "devbaton/ui-cases/v1",
  "cases": [{
    "id": "save-mode",
    "expected": "The confirmation reads Saved after tapping Save.",
    "steps": [
      { "action": "visible", "testId": "save" },
      { "action": "click", "testId": "save" },
      { "action": "text", "testId": "save_state", "value": "Saved" }
    ]
  }]
}
```

- The CLI accepts UTF-8 JSON up to 512 KiB, including unversioned `{ "cases": [...] }` and existing `uiforge/page-cases/v1` documents. Supply `--target` explicitly even for a legacy library.
- Each case needs a unique ID, a human-readable expected outcome and 1–150 ordered steps. Only the steps determine the checks. End with a UI assertion after the last mutation.
- All targets support `click`, `visible` and exact `text`. Native targets also accept `relaunch`. Web accepts the existing `go`, `reload`, `fill`, `select`, `value` and `response` operations. A Web response cannot replace a UI assertion. Unsupported steps fail export.
- Use the same stable IDs on all targets or supply a per-target case variant. The UI must already expose the specified IDs. Prepare test data, device locale and start screen before running. Each case must stand alone. Launching retains application data.

## Run the artifact

| Target | Identifier | Execution |
| --- | --- | --- |
| Web | `data-testid` | Register the exported page-case JSON in the project's `caseLibrary`, import the suite and run browser checks. |
| ArkUI | `.id()` | Import the page-case JSON into the project's UI test check. A compatible device and HAP are needed to verify the UI. |
| iOS | `accessibilityIdentifier` | Add the Swift file to the application's XCUITest target. Select a simulator or device and run the generated tests in Xcode. |
| Android | Resource entry name or Compose test tag | Add the Kotlin file to the app's `src/androidTest/java/devbaton/generated/`. Run the instrumentation tests on a connected emulator or device. |

Web and ArkUI files retain the existing `uiforge/page-cases/v1` wire format. See [Testing and acceptance](../docs/guide.md#testing-and-acceptance) for project configuration and evidence requirements.

**iOS.** A text assertion compares the [XCUIElement](https://developer.apple.com/documentation/xcuiautomation/xcuielement) accessibility label. Visibility requires one matching identifier with an on-screen frame. Taps additionally require an enabled and hittable target. A relaunch terminates and launches the application.

**Android.** Configure `androidx.test.runner.AndroidJUnitRunner`, AndroidX JUnit 4 and [UI Automator](https://developer.android.com/reference/androidx/test/uiautomator/UiObject2) for the instrumentation test. The generated class targets the app under test and expects a launchable activity. For [Compose tags](https://developer.android.com/develop/ui/compose/testing/interoperability), enable `testTagsAsResourceId` on the containing semantics subtree. Text checks compare the node's text. A relaunch recreates the activity task while keeping the instrumentation process alive. It does **not** verify persistence across process death.

Both native source adapters poll up to five seconds per lookup and require a unique ID with nonempty bounds. Screenshots, visual fidelity, scrolling, device provisioning and reporting results into the DevBaton acceptance workflow remain separate steps. Review generated files and record actual execution evidence before acceptance.

## 导出界面测试

无需关联仓库、选择项目语言或连接设备。先写[通用用例](examples/ui-cases.json)，导出时按[示例命令](#quick-start)指定 `--target`。省略 `--out` 可查看结果。已存在的文件不会被覆盖。

| 目标 | 产物 | 实际验证方式 |
| --- | --- | --- |
| `web` | 浏览器用例 JSON | 页面用 `data-testid`，从项目用例库导入并运行浏览器测试。 |
| `arkui` | ArkUI 用例 JSON | 组件用 `.id()`，在配置了 HAP 和设备的项目运行界面测试。 |
| `ios` | Swift 源码 | 用 `accessibilityIdentifier` 定位，比较控件的辅助功能标签。把文件加入 XCUITest 目标，在模拟器或真机运行。 |
| `android` | Kotlin 源码 | 使用资源名，或为 Compose 启用 `testTagsAsResourceId` 后使用测试标签。把源码放入应用模块的 `src/androidTest/java/devbaton/generated/`，配置 AndroidJUnitRunner、AndroidX JUnit 4 和 UI Automator 后运行。 |

每条用例最多 150 步。四个目标都支持 `visible`、`click`、`text`。最后一次操作后必须有界面断言。原生平台另支持 `relaunch`，Android 会重建界面任务，进程仍在运行。请另行验证进程退出后的持久化效果。Web 专用步骤不会被静默省略。

**导出成功仅表示已生成文件。** 实际执行前需准备好测试数据、语言环境和起始页面。iOS 和 Android 导出的源码需要分别运行和归档证据，当前不会自动回写验收结果。详见[测试与验收](../docs/guide.zh-CN.md#测试与验收)。
