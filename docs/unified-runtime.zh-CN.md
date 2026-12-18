# 在不同入口使用同一个项目

| 我想做什么 | 入口 | 准备条件 |
|---|---|---|
| 在现有会话按规范设计、开发或做验证 | skills/devbaton-rules 和离线工具包 | Node 24。网页实测另需 Chromium |
| 在 DSH 会话里查资料、启动已批准任务、看进度和复跑用例 | 输入框旁的 DevBaton | 本机 MCP 已运行，项目已绑定会话目录 |
| 在其他桌面会话里完成需求到交付 | DevBaton MCP 与阶段 Skills | 按会话目录打开项目，先确认需求和任务范围 |
| 在工作台完成讨论和分派 | 项目助手与任务看板 | 在模型设置里选择主 Agent 和角色，按需启用 Pi |
| 查看完整证据、终验或发布 | 工作台的对应运行 | 人工核对候选提交、检查结果和交付策略 |

## 在 DSH 使用

先按[快速开始](../README.zh-CN.md#快速开始)启动本机服务。在 DSH 打开项目所在目录。DevBaton 卡片只读取已绑定项目。未绑定时先在工作台接入。不要在同一会话重复挂载相同功能的工具。

- Web 运行 `npm run dsh:web` 并打开终端给出的本机地址。默认用独立的 `~/.devbaton/dsh`，也可指定 DSH_HOME。关闭进程即可停用，运行 `node scripts/dsh-web.cjs --unlink` 移除链接。
- 桌面版先启动一次以创建 Profile，退出后在源码根目录运行 `node scripts/dsh-desktop.cjs status`。用 `node scripts/dsh-desktop.cjs install` 安装，重启 DSH。用 `node scripts/dsh-desktop.cjs remove` 移除后再移动源码目录。脚本只支持标准块列表，遇到手动安装、其他来源的同名插件或修改过的托管区块会停止。保留已有自定义配置。
- 选中需求版本后，主会话可以通过 `devbaton_status` 读取摘要。绑定只在当前宿主会话内有效。变更目录或版本后重新核对。关闭卡片只停止刷新，不取消任务。
- 卡片仅为可以启动的任务提供开始操作。确认票据有效期 90 秒，重新绑定、过期或使用后需要刷新。复跑使用画面上显示的执行仓库提交与用例库版本，直接操作测试应用。详细截图、全量列表和终验仍在唯一工作台。不要让模型代点终验。
- 没有插件时可使用 MCP 或工作台。DSH 作为执行器是另一项可选设置。已验证的无头任务使用服务进程中的 DEEPSEEK_API_KEY、deepseek-flash 和关闭额外推理。只支持完整文本、单文件初次开发、文本 QA 或评审，隔离环境不开放工具。大范围修改、需要看图或接管旧会话时请选择有对应能力的执行器。

| 验证环境 | 实际覆盖 |
|---|---|
| macOS DSH CLI 0.1.5-rc.1 Web | 真实浏览器加载、关联资料、查看运行、刷新、卸载 |
| macOS Desktop 0.3.0-rc.4 | 安装包自带 Host 和客户端注入，校验会话、授权、重复操作与清理。未操作 Electron 窗口 |
| DSH Headless 0.1.5-rc.2 | 独立开发、QA 和评审、超时、取消。版本不匹配时停用该执行器 |

## 离线验证与升级

在有依赖的源码根目录运行 `node scripts/pack-local.cjs ../baton-kit`。目标目录须不存在。可复制生成目录到离线机器，保留旧目录用于回退。以下命令在新目录执行，无需 DevBaton 服务或模型授权。

```sh
node scripts/local.cjs verify-pack
node scripts/local.cjs design fixtures/ship-card.svg
node delivery/examples/demo/alarm-plan.cjs > alarm.json
node scripts/local.cjs plan alarm.json approved
node scripts/local.cjs verify approved/manifest.json
node scripts/local.cjs inspect approved/page-cases.json
node scripts/local.cjs run
```

- `verify-pack` 核对分发文件摘要，只用于发现损坏或混装。应从可信来源获取包。新包检查失败时继续用旧目录，保留旧版计划和证据。
- `design` 也接收 PNG、HTML、CSS。PNG 只提供原稿信息，交互语义仍要核对。完整资料在项目里按需读取。
- `plan` 读取已有结构化需求，生成 Story.md、cases.xlsx、page-cases.json 和清单。把 page-cases.json 在测试中心预览后导入，重复内容不新增版本。撤回只恢复最近一次保存前的库，保留历史运行。
- `run` 无参数只验证内置示例。运行项目用例用 `node scripts/local.cjs run project.json`，由可信项目配置指定仓库、用例库和实际执行命令。核对提交和设备后再运行。单独视觉对比用 `node scripts/local.cjs visual design.png actual.png evidence`。
- 重复测试用 `node scripts/local.cjs soak project.json approved/page-cases.json 20 ../soak-report`。使用干净的 Web 测试仓库和独立输出目录。每轮重建浏览器，共用被测服务，保存逐轮采样与第一次失败前后的证据。内存趋势只作排查线索。没有验证同一个浏览器连续运行数小时的内存泄漏。
- 设备用 `node scripts/local.cjs board board.json` 预检，确认后追加 `--run`。设备缺失不得记录通过。硬件、签名和系统权限由实际设备决定。

## 项目助手的外部资料

Pi 只在问题中显式写入 `/ref guide 帮我核对用例` 时读取指定资料。在本机 `~/.devbaton/references.json` 中按项目、执行仓库绝对路径和实际模型授权。配置示例中的所有值都要按本机调整。

```json
{
  "version": 1,
  "entries": [
    {
      "name": "guide",
      "project": "shop",
      "repo": "/work/shop",
      "allowSendTo": "deepseek/deepseek-flash",
      "kind": "skill",
      "file": "/work/skills/guide/SKILL.md",
      "sha256": "替换为文件的 SHA-256"
    }
  ]
}
```

允许读取的 Skill 只提供文本。内容变化后先复核再更新摘要。读取 MCP 时保留同样的项目、仓库和模型限制，将 kind 改为 mcp，以 url、server、tool 和 readOnly 取代 file 与 sha256。URL 只接受本机回环 HTTP 的 /mcp 路径，readOnly 必须为 true，服务须声明工具只读、无破坏性且无需参数。只接入可信服务。资料会发送到指定模型，不会自动运行第三方脚本或授权派发。

## 维护和验收

- 在 delivery/core/risks.cjs 维护业务风险，在 delivery/core/executors.json 维护角色和模型能力，在 delivery/core/contract.cjs 维护工作流动作与看板请求。执行 `node scripts/sync-rules.cjs` 更新分发内容，执行 `node scripts/sync-rules.cjs --check` 检查漂移。
- `npm run verify:dsh` 验证 Web，`node scripts/verify-dsh-desktop.cjs` 验证 macOS 宿主。两者都要求当前源码目录已绑定 devbaton 和本机服务可用。测试只在临时会话里关联已存在的资料。
- 真实模型演练会消耗额度，并将示例资料发给所选服务。仅在已准备 Pi 和对应凭据时运行 `node delivery/examples/verify-live-board.cjs --codex --pi --pi-dev --pi-checks` 或 `node delivery/examples/verify-live-board.cjs --codex --pi --dsh-packets`。示例沿用 codex 作为执行器名称，实际角色以运行回执的 provider 为准。两种模式都由 Pi 规划，停在人工终验。
