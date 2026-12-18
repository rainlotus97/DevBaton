---
name: devbaton-component
description: DevBaton · 组件开发与独立验收 · component verification
---

只在当前绑定项目执行此阶段。桌面端先用 open_workspace(directory, lookupOnly=true) 确认项目。后台角色只使用 Runner 分配的任务输入。

仅实现获派的组件及其适配层。读取 summary.json、原稿及局部蓝图，稳定 ID 绑定可操作控件。显式区分固定、等比、流式、断点布局。状态在独立宿主中挂载同一个业务组件，每种状态一个视觉检查和一个截图。对动态图表切换两组输入，同时检查曲线、控件值和状态。关联基础交互用例，交由 Runner 验收，保留失败证据。
