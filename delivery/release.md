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
- With `github.autoMerge: true`, the published run offers **核对并合并 PR**. This is a separately confirmed one-shot operation. The service checks the exact repository, PR, source branch, head SHA, base SHA, acceptance, review and CI records. It requires an open non-draft PR, a clean merge state, passing checks and approval for the current head. Incomplete data stops the attempt. There is no background polling or automatic promotion from draft. If checks are pending, retry after they finish.
- A changed target requires replanning. A changed candidate requires a new review. A merge conflict reports `return-to-developer` for human handoff. This operation cannot silently initiate another development run.

Run `node --test tests/independent-t05.test.js tests/delivery-publish.test.js` to exercise local Git repositories and a loopback GitHub fixture. These tests do not contact an external repository.

## 中文

以上设置适用于已配置 GitHub 发布凭据的项目。可选的 `github.commit` 会逐条检查获批基线到候选提交之间的标题。开发任务自动提交时，请在任务标题中使用同一格式。

在验收页展开「发布预览」，点击「核对提交与分支」。预览读取本地跟踪分支，以整批变更模拟拣选，保持现有分支和工作区不变。无本地引用时显示未知，正式推送前另行校验真实远端。需要实际同步分支时由维护者处理。

本地验收后按「确认归档」。创建草稿 PR 需要单独确认。配置 `github.autoMerge: true` 后，已发布记录可使用「核对并合并 PR」，逐次授权后仅在目标、候选、审批与检查均满足时执行一次。服务不会自动退出草稿或轮询。冲突将提示交回开发，目标分支变化需重新规划。
