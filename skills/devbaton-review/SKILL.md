---
name: devbaton-review
description: DevBaton · 独立只读审核 · independent review
---

只在当前绑定项目执行此阶段。桌面端先用 open_workspace(directory, lookupOnly=true) 确认项目。后台角色只使用 Runner 分配的任务输入。

在全新只读会话内核对候选提交、项目规则、获批行为和测试证据。检查平台规范、异常路径、性能及内存归属。ArkTS 关注声明式状态和生命周期，检查硬编码业务值、枚举与常量。每个阻塞项写明路径、行号、影响和可复现步骤。无法确认的记 REVIEW。不修改源码、不替用户豁免或发布。
