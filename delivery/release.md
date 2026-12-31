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
- For unattended GitHub delivery, configure `autoMerge: true` and `prMode: ready_pr` **before planning**, then authorize this plan, repository, unprotected target and base commit at start. The runner can submit a ready PR after independent QA and review. The publisher rechecks authorization and exact head, base, repository, approval and CI before merging. Try the merged result before archiving.
- A draft grant never authorizes merging. The separate **核对并合并 PR** action still requires explicit approval for a published PR. Missing approval or CI blocks merging. A changed head invalidates previous evidence, a changed base requires replanning and a conflict returns to development.

### Evidence required for automatic merge

1. The tester runs the approved functional cases against the base commit before the first development job. At least one case needs a recorded assertion failure. A timeout, missing control, environment failure, waiver or later repair cannot supply that evidence. The same cases must all pass on the current candidate with traces and captures.
2. Configure a required `mode: visual` check for each state and theme to verify. Web UI changes require both themes per state and viewport. Only a declared service-only change with approved paths, a matching measured diff and a successful response-field assertion can mark visuals inapplicable. Keep approved IR and PNG files in the base commit outside task write paths. The service rechecks the references and compares actual screenshots against the configured thresholds. An external verifier must report the configured `theme` and `state` (or `stateName`). Changing the factory's appearance only affects the display.
3. Open **Software factory** and select the run. Expand either check to inspect evidence. Missing evidence, a changed candidate, a different plan or an older run without the initial test keeps the merge locked. Start a new plan if pre-development evidence is missing. Draft creation remains independent.

Run `node --test tests/focus-publish.test.js tests/merge-checks.test.js tests/pr-automerge-e2e.test.js tests/independent-t05.test.js tests/delivery-publish.test.js` to exercise local Git repositories and a loopback GitHub fixture. These tests do not contact an external repository.

## 中文

以上设置适用于已配置 GitHub 发布凭据的项目。可选的 `github.commit` 会逐条检查获批基线到候选提交之间的标题。开发任务自动提交时，请在任务标题中使用同一格式。

在验收页展开「发布预览」，点击「核对提交与分支」。预览读取本地跟踪分支，以整批变更模拟拣选，保持现有分支和工作区不变。无本地引用时显示未知，正式推送前另行校验真实远端。需要实际同步分支时由维护者处理。

在计划生成前为 GitHub 配置 `autoMerge: true` 和 `prMode: ready_pr`，开工时授权当前计划、仓库、非保护目标分支和基线。独立 QA 与评审通过后，流程可自动提审。合入前重新核对授权、目标、候选、仓库批准和 CI。合入后再实际体验并归档。草稿授权仅限草稿，手动「核对并合并 PR」仍需逐次确认。目标变化须重新规划，候选变化须重新验证。

### 自动合入需要的证据

1. 开发前，测试器在获批的基线提交上运行功能用例。至少一条断言应记录预期值与实际值的差异。超时、找不到控件、环境异常、豁免和后续返修都不能作为红灯。候选提交上的同一套用例须全部通过，并保留步骤和截图。
2. 为每个需要验收的状态和主题分别配置必检的 `mode: visual` 检查。Web 界面每种状态和尺寸都需要深浅两色。只有计划和实际改动均可证明仅涉及服务端，且真实响应字段断言通过，视觉才可标注「不适用」。基线提交中应包含已认可的 IR 文件和 PNG 基准图，且位于任务允许修改的路径之外。服务会重新核对基准并按阈值比较实测截图。外部验证器的报告须注明已配置的 `theme` 和 `state`（或 `stateName`）。工厂外观开关只改变面板显示。
3. 在「软件工厂」选择运行，点击 TDD 或视觉状态查看证据。证据缺失、提交变化、计划不匹配或旧运行没有开发前测试时，自动合入保持锁定。缺少开发前证据时需要新计划。创建草稿 PR 保持独立。
