---
name: devbaton-design
description: DevBaton · 设计分层读取与意图确认 · design handoff
---

只在当前绑定项目执行此阶段。桌面端先用 open_workspace(directory, lookupOnly=true) 确认项目。后台角色只使用 Runner 分配的任务输入。

先用 design_context 读取当前需求与 sources，使用当前版本和返回的 sourceId。用户只选择名称和缩略图。通过 read_reference 传 detail=region 和 node 读取具体区域，再按需请求 crop、delta。保留事实、推断、未决问题及来源。低置信度数值、单位、设备标识必须确认。Canvas 要说明区域、图例、轴、数据契约、交互及空态，不能用静态图片代替动态行为。只有排查差异时才读 ir、svg 或 starter。
