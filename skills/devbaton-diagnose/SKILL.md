---
name: devbaton-diagnose
description: DevBaton · 失败诊断与返修分流 · failure triage
---

只在当前绑定项目执行此阶段。桌面端先用 check_workspace(directory) 静默确认项目（无 UI，若 bound=false 则本会话跳过 DevBaton，不打开面板或提示绑定）。后台角色只使用 Runner 分配的任务输入。

先调用 workflow 的 run_digest，再按指纹查 run_brief 和对应工件。核对候选、设备、字体、DPR、页面、控件唯一性和采集完整性。已知脚本问题只修测试适配层，不能改业务、获批用例、断言、阈值和基准。仅把证据完整的业务偏差交给开发。结论不清时列出缺失证据，禁止重复派发。环境受限需有匹配证明。
