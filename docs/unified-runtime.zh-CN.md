# 在不同入口使用同一个项目

| 我想做什么 | 入口 | 准备条件 |
|---|---|---|
| 在现有会话按规范设计、开发或做验证 | skills/devbaton-rules 和离线工具包 | Node 24。网页实测另需 Chromium |
| 在 DSH 会话里查资料、启动已批准任务、看进度和复跑用例 | 会话顶部的 DevBaton 标签 | 本机 MCP 已运行，项目已绑定会话目录 |
| 在其他桌面会话里完成需求到交付 | DevBaton MCP 与阶段 Skills | 按会话目录打开项目，先确认需求和任务范围 |
| 在工作台完成讨论和分派 | 项目助手与任务看板 | 在模型设置里选择主 Agent 和角色，按需启用 Pi |
| 查看完整证据、终验或发布 | 工作台的对应运行 | 人工核对候选提交、检查结果和交付策略 |

## 在 DSH 使用

先按[快速开始](../README.zh-CN.md#快速开始)启动本机服务。在 DSH 打开项目所在目录。DevBaton 标签只读取已绑定项目。未绑定时先在工作台接入。不要在同一会话重复挂载相同功能的工具。

- Web 运行 `npm run dsh:web` 并打开终端给出的本机地址。默认用独立的 `~/.devbaton/dsh`，也可指定 DSH_HOME。关闭进程即可停用，运行 `node scripts/dsh-web.cjs --unlink` 移除链接。
- 桌面版先启动一次以创建 Profile，退出后在源码根目录运行 `node scripts/dsh-desktop.cjs status`。用 `node scripts/dsh-desktop.cjs install` 安装，重启 DSH。用 `node scripts/dsh-desktop.cjs remove` 移除后再移动源码目录。脚本只支持标准块列表，遇到手动安装、其他来源的同名插件或修改过的托管区块会停止。保留已有自定义配置。
- 选中需求版本后，主会话可以通过 `devbaton_status` 读取摘要。绑定只在当前宿主会话内有效。变更目录或版本后重新核对。离开标签只停止刷新，不取消任务。
- 看板仅为可以启动的任务提供开始操作。确认票据有效期 90 秒，重新绑定、过期或使用后需要刷新。复跑使用画面上显示的执行仓库提交与用例库版本，直接操作测试应用。详细截图、全量列表和终验仍在唯一工作台。不要让模型代点终验。
- 没有插件时可使用 MCP 或工作台。DSH 作为执行器是另一项可选设置。已验证的无头任务使用服务进程中的 DEEPSEEK_API_KEY、deepseek-flash 和关闭额外推理。只支持完整文本、最多四个小文件的初次开发（单文件不超过 12 KiB，合计不超过 24 KiB）、文本 QA 或评审，隔离环境不开放工具。大范围修改、需要看图或接管旧会话时请选择有对应能力的执行器。

| 验证环境 | 实际覆盖 |
|---|---|
| macOS DSH CLI 0.1.5-rc.1 Web | 真实浏览器加载、关联资料、查看运行、刷新、卸载 |
| macOS Desktop 0.3.0-rc.4 | 实际窗口查询当前项目、查看分阶段用量与终验链接。另用隔离 Host 测试任务派发、凭据失效和清理 |
| DSH Headless 0.1.5-rc.2 | 小型文本规划、多文件开发、QA 和评审、超时、取消。版本不匹配时停用该执行器 |

### 一次 DSH 交付能做什么

1. 在已绑定目录发出第一条消息后，打开「对话」和「轨迹」之间的 DevBaton 标签。点「新需求」把开头写入原生草稿，再描述目标和验收条件。也可直接说「用 devbaton_discuss 记录这条需求」。已有需求在「需求与设计」关联。批注会追加到当前输入框，检查后自行发送。
2. 选择一个项目规划器生成或修订计划。这会使用配置的模型。逐条看验收标准、任务依赖、路径、用例和复用步骤。有疑问时点「回答」或「批注」。若计划来自别的会话修改，请重新关联。规划器未配置时，先在项目设置选择规划角色。
3. 点击「确认计划」保存草案。点击「加入看板」会校验版本、基线与计划摘要。预检可能随即运行。仅全手动任务可从会话入队。到「任务」选择就绪任务，核对同组范围并开始。自动或定时策略需要在工作台复核。模型工具本身没有开工、验收、发布权限。
4. 「测试与评审」展开本次运行，按角色查看输入、输出和缓存读取，按检查查看执行结果和评审意见。「用例库」可在指定提交复跑已有用例。列表只取近期记录，完整附件和人工终验仍通过工作台查看。取证和评审由项目执行器独立运行，关闭标签不取消任务。
5. 隔离示例使用 `node scripts/verify-dsh-desktop.cjs --live --plan`。它会消耗真实 DSH 模型额度，在临时仓库补充需求、规划两个客户端的冲突保护、复用用例，通过受认证的 Desktop Host 接口模拟点击，检查两个文件的实际改动、浏览器断言、QA 和评审，停在终验前。无参数时只检查宿主。

### 在线检查与回退

- 在标签里点「检查更新」或运行 `npm run update:check`，主动查询 GitHub 的 dev 分支。离线时可继续使用。dev 是开发分支。
- 仅在专用、干净、跟踪官方 origin/dev 的 dev 安装目录执行 `npm run update:apply`。先等任务结束，停止项目执行器，运行 `npm run desktop:stop` 并退出 DSH。自定义注册表请设置 UIFORGE_PROJECTS。执行器和工作台不会被强行关闭。
- 命令固定使用官方 HTTPS 地址，将目标提交检出至临时工作树，按锁文件准备依赖，运行类型检查、构建以及插件和更新测试。验证通过后再核对原目录和提交，只允许快进。若失败，保留原版本并检查终端信息。升级后重启项目执行器，运行 `npm run setup` 并重启 DSH。
- 需要回退时，同样先停止服务。执行 `npm run update:rollback` 只还原最近一次记录对应的源码和依赖版本，可能需要联网安装依赖。用户数据和数据库不随代码倒退，跨数据格式更新前另行备份。插件检测到磁盘版本变化时暂停服务请求，重启后再操作。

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
