---
name: devbaton-web
description: 用 DevBaton 和真实浏览器验证 Web 页面、状态组件或 HTML 应用，检查 DOM 操作、视觉差异和截图时间线。适用于页面黑盒回归和验收。
---

先从目标项目读取批准用例、测试入口、候选 SHA 和数据集。以下 npm 命令在 DevBaton 仓库运行，目标仓库另行指定。记录运行目录，不要上传私有截图。

1. 使用受信的项目配置。核对 platform 为 web，repo 指向目标，caseLibrary.path 是已提交的 JSON，checks.functional.mode 为 web。检查启动命令和测试数据范围。执行 `npm run verify:cases -- --config "$PROJECT_CONFIG"`。命令使用目标 HEAD，未提交改动需另用项目自己的预览流程验证。无配置执行只会跑内置演示。
2. 手工或项目 Playwright 补测时，通过页面快照定位唯一的 data-testid 或角色和可访问名称。用户操作后重新查询 DOM，核对业务状态；保存后重载再次断言。对失败、长文本、空数据和禁用状态按批准范围分别取证。捕获浏览器原生 dialog 以检查是否意外弹出，避免自动接受。
3. 打开 reports/page-cases/results.json，定位 evidenceDirectory 下的用例目录。用 steps.json 里的 frame 关联同名编号 PNG，events.log 复核操作。只在存在截图时引用。用例覆盖了哪些状态，由观测和断言决定。
4. 视觉验收另跑项目 visual 检查。固定字体、DPR、视口、主题和数据，等图片完成且布局稳定后再比较。等比缩放保留原始尺寸和变换，同时查裁切和内部错位。附对比图和差异区域。功能和视觉分开定级。
