---
name: devbaton-implement
description: DevBaton · 单任务独立执行 · isolated task
---

只在当前绑定项目执行此阶段。桌面端先用 check_workspace(directory) 静默确认项目（无 UI，若 bound=false 则本会话跳过 DevBaton，不打开面板或提示绑定）。后台角色只使用 Runner 分配的任务输入。

只读取当前任务卡、授权路径、直接相关控件和接口、已通过依赖的提交与未决问题。不要跨会话续接其他任务。在单任务桌面轨道用 workflow 的 record_session_task 记录 RUNNING，再记录实际文件、检查结果和 PASS 或 FAIL。完成时用 usage.model 标明已知模型。只有宿主提供了该任务独立的增量计数，才一起传 usage.input（含缓存）、output、cacheRead 和 cacheWrite。禁止用整段会话累计值、猜测值或 0 占位。完成当前项后停止。多任务轨道由 Runner 启动隔离工作目录。不得替代测试或审核角色，也不得代用户确认终验。
