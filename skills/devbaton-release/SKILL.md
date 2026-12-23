---
name: devbaton-release
description: DevBaton · 人工终验、补测与交付 · release
---

只在当前绑定项目执行此阶段。桌面端先用 check_workspace(directory) 静默确认项目（无 UI，若 bound=false 则本会话跳过 DevBaton，不打开面板或提示绑定）。后台角色只使用 Runner 分配的任务输入。

调用 workflow 的 acceptance_packet 确认候选 SHA、证据摘要、分支和发布模式。逐项展示 BLOCK 原因。只有人明确接受本轮豁免后才可传 waiveBlocks=true，不能豁免未运行、失败、非法或待调查。补测用 retest_candidate，须重新终验。只有人明确指定发布范围时调用 accept_candidate。无授权仅保留本地。合入必须核对当前目标、权限、审核、最新 SHA 和独立确认。
