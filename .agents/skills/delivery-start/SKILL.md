---
name: delivery-start
description: Plan, start, resume and accept a DevBaton delivery in one desktop Agent conversation or terminal.
---

For the devbaton MCP server, start with open_workspace(directory) using the absolute project folder selected by the user. Use the bound workflow only, omit projectId, and route actions through workflow({action,input}). Show any review items needing the user first. Only the full settings page can rebind a folder.

Use `project_info` to confirm the project and HEAD. Recover IDs with `list_drafts` or `list_runs`. For an existing run prefer `run_brief({runId})`. Fetch `run_status` and individual artifacts only for details. Share the run ID and panel link across clients. Without registered MCP, use `npm run delivery -- up -c project.yaml` with the actual manifest and printed address.

For a test-only request, pass the saved draftId, version and displayed baseSha to `test_draft`. It runs machine checks on committed HEAD. Report the HAP build and device result separately. If canRetest is true, `retest_candidate` takes runId and candidateSha plus the current acceptanceKey when awaiting acceptance. It invalidates prior acceptance and may rerun paid QA and review. Testing grants no permission to develop or publish.

Use delivery-requirements for the plan. Show behaviors, exclusions, owned paths, dependencies, execution modes, checks, distinct agent profiles, fallbacks, budget, destination, revision and planHash. On explicit approval call `approve_and_start` with draftId, version, approval equal to revision and planHash. For an existing candidate include candidateSha in validation and start. Revalidate any plan change.

Use `schedule_task` to release or defer eligible work. `pause_run` blocks new dispatches. `stop_attempt` stops one job. On a quota hold, confirm availability or use `reassign` with a chosen same-role profile, then `resume_run`. Respect run.agentRoles and approved fallbacks. Obtain approval before extending budget. Report prompt bytes and confirmed session reuse separately from provider token counts.

At awaiting_acceptance read `acceptance_packet`, offer `start_preview` and give the human a short verification checklist. For preview, feedback and acceptance bind runId, candidateSha and acceptanceKey. Use `request_changes` with caseId and feedback for corrections. Revise the draft for new behavior. Only call `accept_candidate` after the human selects local retention or explicitly authorizes draft_pr for that candidate and target.

When allowed and requested, pass autoDraftPR true to `validate_draft`. Explain the repository, branch, selected tasks, checks and automatic push. Only after separate authorization pass this planHash as autoDraftPR to `approve_and_start`. Report the resulting Draft PR for human review. Never merge or deploy.
