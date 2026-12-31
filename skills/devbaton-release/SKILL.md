---
name: devbaton-release
description: DevBaton · 人工终验、补测与交付 · release
---

只在当前绑定项目执行此阶段。桌面端先用 check_workspace(directory) 静默确认项目（无 UI，若 bound=false 则本会话跳过 DevBaton，不打开面板或提示绑定）。后台角色只使用 Runner 分配的任务输入。

手动发布时，调用 workflow 的 acceptance_packet 确认候选 SHA、证据摘要、分支和发布模式。逐项展示 BLOCK 原因。只有人明确接受本轮豁免后才可传 waiveBlocks=true，不能豁免未运行、失败、非法或待调查。补测用 retest_candidate，须重新终验。只有人明确指定发布范围时调用 accept_candidate。无授权仅保留本地。合入必须核对当前目标、权限、审核、最新 SHA 和独立确认。

自动合入仅适用于 GitHub 正式 PR。需在开工时授权特定计划、仓库、非保护分支和基线。通过 run_status 检查当前候选、计划与轮次的 mergeChecks.eligible。TDD 须有开发前真实失败和本轮通过的同一组用例。Web 界面须通过每个状态的深浅色检查，只有计划与实际差异均证明是纯服务端且契约通过，视觉才可为 NOT_APPLICABLE。未知影响、旧证据、环境豁免或撤销授权均须阻止合入。独立 QA、评审、仓库批准与 CI 均须通过。交给工作流提交和复核，合入后再由用户实际体验、归档或打回。

自动草稿仅授权建草稿。手动合入仍须服务提供 mergeBase，用户逐次授权后才可调用 merge_pr。
