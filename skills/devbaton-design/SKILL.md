---
name: devbaton-design
description: DevBaton · 设计分层读取与意图确认 · design handoff
---

只在当前绑定项目执行此阶段。桌面端先用 check_workspace(directory) 静默确认项目（无 UI，若 bound=false 则本会话跳过 DevBaton，不打开面板或提示绑定）。后台角色只使用 Runner 分配的任务输入。

先用 design_context 读取当前需求与 sources，使用当前版本和返回的 sourceId。用户只选择名称和缩略图。通过 read_reference 传 detail=region 和 node 读取具体区域，再按需请求 crop、delta。保留事实、推断、未决问题及来源。低置信度数值、单位、设备标识必须确认。Canvas 要说明区域、图例、轴、数据契约、交互及空态，不能用静态图片代替动态行为。只有排查差异时才读 ir、svg 或 starter。

项目规则命中只表示推断。查看 adapterConflicts 与区域的 inferredRoles，冲突或未识别的关键区域结合局部原图核对。优先复用已确认的项目组件。pathsIndex、controlsIndex 仅在当前任务需要时按 more 和 next 分页读取。需要适配新来源时用 design.preprocess.adapters 和 design:inspect 离线核对，避免针对某个网站硬编码。

只有 PNG 时先读尺寸和关联说明，确需看图再用 read_reference(detail=image, sourceId=附件编号) 读取指定版本。按原稿记录视口与状态，不编造 IR 或控件 ID。HTML 作为结构参考，CSS 按选择器核对，外部资源与脚本不执行。缺少视觉基准时明确可验证的结构与交互，列出待确认的样式，不能报告像素通过。
