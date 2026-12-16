---
name: devbaton-board
description: 在真实 OpenHarmony 开发板或华为 HarmonyOS 设备验收已安装的 ArkUI 应用。用 hdc 核对签名 HAP、通过 UITest 操作控件、复核截图和日志。适用于开发板联调、功能回归和验收证据排查。
---

# OpenHarmony 与 HarmonyOS 设备验收

在 DevBaton 仓库执行。先区分已安装应用的本地验收与工作流正式候选。正式候选走项目的 arkui-build 和 arkui + uiTest 检查，由 Runner 绑定提交和用例。以下命令只验收已安装包，结果单独留存。

项目级配置使用 platform 为 arkui，arkui.system 可选 openharmony（默认）或 harmonyos。下方独立配置用顶层 system。两者使用同一套 hdc、UITest、控件断言与证据规则，system 仅声明目标，不能替代能力检查。

华为设备由用户在本机 DevEco Studio 中准备与设备和包名匹配的签名及调试授权。不要将证书、私钥、密码或设备号写入仓库。先检查 hdc 连接和 UITest 能力，按手机、平板或电脑实际窗口设置基准。如果无法读回安装包，独立命令停止。需要安装时，在明确获准覆盖测试应用后使用受信的 arkui-build 和 arkui 检查，绑定构建产物摘要和安装结果。若官方工具限制操作，保留原始诊断，不绕过权限，不以开发板通过代替华为真机验收。

1. 确认目标为获准操作的测试应用和测试数据。运行 `hdc list targets`，多板时设置本地环境变量 `HDC_TARGET`。关闭其他占用同一板的任务。请勿修改设备权限、卸载或覆盖已有应用。
2. 在忽略目录 `output/board/` 创建 local.json。hap 相对配置文件定位，默认 module 为 entry。将下例替换成获批的包、Ability、用例和真实 .id()。同一屏的 ID 必须唯一。状态变化、错误路径、恢复及重启后持久化按业务分别编写。独立用例显式建立初始状态。

```json
{
  "system": "openharmony",
  "bundle": "com.example.acceptance",
  "ability": "EntryAbility",
  "module": "entry",
  "hap": "entry-default-signed.hap",
  "screenshots": "checkpoints",
  "cases": [{
    "id": "save_setting",
    "steps": [
      {"action":"checked","testId":"alarm.switch","value":true},
      {"action":"click","testId":"alarm.switch"},
      {"action":"click","testId":"alarm.save"},
      {"action":"text","testId":"alarm.message","value":"保存成功"},
      {"action":"relaunch"},
      {"action":"checked","testId":"alarm.switch","value":false}
    ]
  }]
}
```

3. 先运行 `npm run verify:board -- output/board/local.json`。只核对设备和已安装包摘要，NOT_RUN 属正常。无法读回安装包时保留诊断，改走受信的候选构建与安装流程。不得用包名冒充版本证据。
4. 确认操作范围后运行 `npm run verify:board -- output/board/local.json --run`。按控制台给出的独立目录查看 results.json、用例 JSON、日志和截图。截图文件为 用例ID-帧号.png，帧号来自步骤的 frame。复用同图不代表复用断言。按需读失败前后帧，避免将整轮控件树、截图或设备序列号发给模型。
5. 逐例报告候选哈希、操作后新快照、预期与观测、日志及帧引用。只有明确的截屏权限或能力诊断且真实控件断言完整时才允许功能 PASS 并标明无截图。视觉另跑，每个状态单独取图。无截图时视觉 BLOCK 须保留环境证明。传输失败、控件不唯一或未执行不能豁免。
6. 先区分安装包、环境、脚本定位、基准和应用缺陷。相同候选环境复测最多一次。同根因修复后仍失败则停止自动返修，保留两轮目录。禁止降低获批阈值或改写预期。已证实的环境 BLOCK 可到终验，由人豁免后提审，补测前禁止自动合入。
