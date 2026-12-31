# GitHub release controls

Use these optional settings in a project already configured for GitHub delivery. Keep the existing repository, target, grant and publisher credentials. The example names are placeholders.

```yaml
profile: delivery
target: main
github:
  repository: owner/project
  target: main
  commit:
    template: "{type}({scope}): {description}"
    types: [feat, fix, refactor, docs, test]
  cherryPick:
    targets: [release/2.0, release/2.1]
  autoMerge: false
```

- The optional commit rule checks **every commit** between the approved base and the candidate. The two templates are `{type}({scope}): {description}` and `{type}: {description}`. Use compatible task titles when the worker generates commit subjects from them. Omit `commit` to preserve the original policy.
- **发布预览 → 核对提交与分支** calls `release_preview` with the current run ID and candidate SHA. The local preview uses remote-tracking refs. An absent ref is unknown. The publisher independently verifies the actual remote base and candidate before creating a draft PR.
- Branch previews simulate applying the whole approved change as a squashed patch. The worker uses a disposable object database. A preview cannot update a branch. A conflict needs developer intervention and a new review.
- Draft PR creation and local acceptance remain separate actions. The local option requires **确认归档**. No GitHub action appears for local-only candidates.
- Enable `release.autoMerge: true` or `github.autoMerge: true` **before planning**. A published run can offer **核对并合并 PR** only after both checks pass. This is a separately confirmed one-shot operation. The service checks the exact repository, PR, source branch, head SHA, base SHA, acceptance, review and CI records. It requires an open non-draft PR, a clean merge state, passing checks and approval for the current head. Incomplete data stops the attempt. There is no background polling or automatic promotion from draft. If checks are pending, retry after they finish.
- A changed target requires replanning. A changed candidate requires a new review. A merge conflict reports `return-to-developer` for human handoff. This operation cannot silently initiate another development run.

### Evidence required for automatic merge

1. The tester runs the approved functional cases against the base commit before the first development job. At least one case needs a recorded assertion failure. A timeout, missing control, environment failure, waiver or later repair cannot supply that evidence. The same cases must all pass on the current candidate with traces and captures.
2. Configure a required `mode: visual` check for each state and theme to verify. Use separate light and dark checks for a two-theme release. Keep approved IR and PNG files in the base commit outside task write paths. The service rechecks the references and compares actual screenshots against the configured thresholds. An external verifier must report the configured `theme` and `state` (or `stateName`). Changing the factory's appearance only affects the display.
3. Open **Software factory** and select the run. Expand either check to inspect evidence. Missing evidence, a changed candidate, a different plan or an older run without the initial test keeps the merge locked. Start a new plan if pre-development evidence is missing. Draft creation remains independent.

Run `node --test tests/merge-checks.test.js tests/pr-automerge-e2e.test.js tests/independent-t05.test.js tests/delivery-publish.test.js` to exercise local Git repositories and a loopback GitHub fixture. These tests do not contact an external repository.

## 中文

以上设置适用于已配置 GitHub 发布凭据的项目。可选的 `github.commit` 会逐条检查获批基线到候选提交之间的标题。开发任务自动提交时，请在任务标题中使用同一格式。

在验收页展开「发布预览」，点击「核对提交与分支」。预览读取本地跟踪分支，以整批变更模拟拣选，保持现有分支和工作区不变。无本地引用时显示未知，正式推送前另行校验真实远端。需要实际同步分支时由维护者处理。

本地验收后按「确认归档」。创建草稿 PR 需要单独确认。在生成新交付计划前配置 `release.autoMerge: true` 或 `github.autoMerge: true`。已发布记录通过双验收后才可使用「核对并合并 PR」，逐次授权后仅在目标、候选、审批与检查均满足时执行一次。服务不会自动退出草稿或轮询。冲突将提示交回开发，目标分支变化需重新规划。

### 自动合入需要的证据

1. 开发前，测试器在获批的基线提交上运行功能用例。至少一条断言应记录预期值与实际值的差异。超时、找不到控件、环境异常、豁免和后续返修都不能作为红灯。候选提交上的同一套用例须全部通过，并保留步骤和截图。
2. 为每个需要验收的状态和主题分别配置必检的 `mode: visual` 检查。要覆盖深浅两色，请各配一项。基线提交中应包含已认可的 IR 文件和 PNG 基准图，且位于任务允许修改的路径之外。服务会重新核对基准并按阈值比较实测截图。外部验证器的报告须注明已配置的 `theme` 和 `state`（或 `stateName`）。工厂外观开关只改变面板显示。
3. 在「软件工厂」选择运行，点击 TDD 或视觉状态查看证据。证据缺失、提交变化、计划不匹配或旧运行没有开发前测试时，自动合入保持锁定。缺少开发前证据时需要新计划。创建草稿 PR 保持独立。
