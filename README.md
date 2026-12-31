# <img src="assets/devbaton.svg" width="36" alt=""> DevBaton

**English** · [简体中文](README.zh-CN.md) · [User guide](docs/guide.md) · [使用指南](docs/guide.zh-CN.md)

DevBaton is a local workbench for turning a design, bug report, technical change or product brief into reviewable changes. Collect SVGs from a design tool, plan in your existing agent conversation, and inspect the evidence before accepting a candidate.

[Quick start](#quick-start) · [Choose a workflow](#choose-a-workflow) · [Connect a repository](docs/guide.md#connect-a-repository) · [Testing and acceptance](docs/guide.md#testing-and-acceptance) · [Troubleshooting](docs/guide.md#troubleshooting)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/devbaton-dark.png">
  <img src="docs/images/devbaton.png" alt="DevBaton · Projects and tasks">
</picture>

## Quick start

Use Node.js 24, npm and Git. For Web checks and SVG captures, run `npx playwright-core install chromium-headless-shell` after setup. macOS uses the standalone shell to avoid flashing browser icons in the Dock. Run the commands from a local checkout.

```sh
git clone https://github.com/rainlotus97/DevBaton.git
cd DevBaton
npm run setup
```

On Windows, double-click `DevBaton.vbs`. On macOS, use `DevBaton.command`. Setup installs dependencies, starts the local service, attempts Codex MCP registration and installs bundled skills. To leave client configuration untouched, run `npm run setup -- --no-codex`. Open **More → Setup** to connect a repository and review optional GitHub access. See the [SVG adapter example](docs/examples/design-adapters.yaml).

For daily work, open the [full workspace](http://127.0.0.1:47653/) with `npm run open -- -full`. Use the language switcher at the top if you prefer the Chinese guide.

### One workspace for every project

Choose a project on first use or click **+ New Project**. The browser remembers your choice per registry and reopens that task board. Use **All Records** to search history. Click the project name to switch, add or remove projects. **More** contains commands, folder bindings and the recycle bin. This preference leaves the agent’s folder binding unchanged.

1. Choose **+ New** -> **New Task** for one change or **Start from Brief** for a brief. Save and return to the board.
2. In [Task Orchestration](http://127.0.0.1:47653/?view=plan), select tasks and click **Copy Orchestration Prompt**. Paste into the agent chat bound to that project to discuss dependencies, owners and acceptance. Copying never dispatches work.
3. For an existing execution plan choose **Plan & Dispatch**. In **Edit Task**, set the developer, dependencies and allowed paths. Choose automatic, manual release, scheduled execution or skip. Click **Save Draft -> Validate & Preview -> Confirm & Run**.
4. Inspect cases and evidence in [Test Center](http://127.0.0.1:47653/?view=tests). Open **Task Orchestration -> Progress & Takeover** to pause future dispatches, reschedule or reassign work.

Open [Software factory](http://127.0.0.1:47653/?view=factory) from Home or **Task Orchestration**, type `$devbaton-factory` or run `npm run open -- -factory`. A matching project opens directly. Otherwise choose an online project or try the demo. Switching projects leaves agent folder bindings unchanged. The factory starts in dark mode and remembers your choice of dark, light or system appearance.

Select **Needs you** to find paused work. Select a card to follow a brief through planning and delivery. Empty lanes collapse automatically. Choose **Show all lanes** for the entire workflow. Click a check or a window title for activity, test evidence, visual differences or delivery details. **View captures** loads images on demand. Press **Esc** to return. In an expanded run window, choose **Copy review prompt** and paste into Codex for a read-only review scoped to that project, run and candidate. **Play demo** uses isolated sample data.

[Automatic merge](delivery/release.md) requires both TDD and visual checks on the same candidate. Once enabled, new delivery plans run the approved cases before development. At least one assertion must fail on the base, then the entire suite must pass on the candidate. Configure a separate visual check and approved reference for each required state and theme. Appearance preferences, repair screenshots and older runs cannot satisfy these checks. Merging still requires separate confirmation for the specific PR.

In [design assets](http://127.0.0.1:47653/?view=assets), paste SVG or use **Import SVG**. Select artwork and choose **Use for Task** or **Use for Brief**. Confirm **Delete** in the project switcher to move it to the bin and suspend its folder binding. Source files, tasks and artwork remain intact. Active jobs continue. Use **Recycle Bin -> Restore** to restore the project.

- In Codex, type `$devbaton-` without a space to find individual skills. Choose `$devbaton-full` to open the dashboard and `$devbaton-help` for the [bilingual command guide](http://127.0.0.1:47653/?view=help). The terminal equivalents are `npm run open -- -full` and `npm run open -- -help`.
- [Export UI tests](http://127.0.0.1:47653/?view=testui) from the same ID-based cases to Swift, Kotlin or JSON for existing runners. See [formats and verification limits](delivery/export-ui.md).
- Upgrading from UIForge? Keep the existing checkout, project registry and hidden data. Run `npm run mcp:install` and reconnect clients. The legacy skill has been removed.

## Choose a workflow

| Goal | Start here | What happens |
| --- | --- | --- |
| One UI change, bug fix or technical task | `npm run open -- -task` | Describe the change or select artwork. Add reproduction steps and an expected outcome if useful. |
| Plan from a document | `npm run open -- -brief` | Attach a brief, save its version and plan stories, tasks and acceptance cases. |
| Inspect a real delivery | `npm run open -- workflow` | Open the current directory's connected dashboard for tests, scheduling, intervention and acceptance. |
| Manage projects | `npm run open -- -full` | Organize collections, choose a workflow or change [directory bindings](http://127.0.0.1:47653/?settings=bindings). |

**One change, one task.** Choose **+ New -> New Task -> Save Task** on the dashboard or **Save Task & Handoff** in a paired panel to keep a task ID, versioned feedback and verification notes. **Discuss Only (Do Not Save)** keeps the exchange temporary. Neither starts execution. [See the single-task examples](docs/guide.md#single-tasks).

> [!IMPORTANT]
> Focused commands use the directory from which you run npm. Opening an unregistered folder for the first time can create a design inbox. It supports task tracking and discussion. [Connect your application repository](docs/guide.md#connect-a-repository) before starting delivery.

## Use it in an agent conversation

```sh
npm run mcp:install
npm run mcp:doctor
```

This registers **devbaton** with the detected Codex CLI. Installation restarts the desktop service. Reconnect your client afterward. Other Streamable HTTP clients can use `http://127.0.0.1:47653/mcp`.

In a client that discovers the [repository skill](.agents/skills/devbaton/SKILL.md), try `$devbaton-task`, select a design, click **Save Task & Handoff**, then send `$devbaton-read`. Plain language also works.

> Open DevBaton for this folder in the right panel. Treat the selection as one component. Identify states and observable tests, then wait for my approval.

The [browser extension](extensions/svg-inbox) collects SVGs. The [workspace](http://127.0.0.1:47653/) manages them. The MCP endpoint is for the agent. All three use the same local service on **47653**. The [entry point reference](docs/guide.md#entry-points) explains which processes run behind it.

## Development

```sh
npm test
npm run verify:desktop
npm run verify:workspace
```

- [User guide](docs/guide.md) covers installation, single tasks, requirements, agents, tests, intervention and Draft PRs.
- [Web configuration](delivery/examples/web.local.yaml) and [OpenHarmony configuration](delivery/examples/project.example.yaml) are starting points. Adapt their paths and commands.
- [Implementation reference in Chinese](delivery/README.md) covers the workflow engine, limits and advanced commands.
- [CI workflow](.github/workflows/acceptance.yml) runs isolated acceptance checks.

Run `npm stop` to stop the Web sandbox and `npm run desktop:stop` to stop the desktop service. These commands retain saved projects. Use only trusted local projects and commands.
