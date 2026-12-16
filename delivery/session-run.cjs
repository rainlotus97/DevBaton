'use strict';
const { randomUUID } = require('node:crypto');
const { SHA, VERSION, hash, json, requireThat, isRecord } = require('./protocol.cjs');
const { object, string, integer, tool } = require('./mcp.cjs');
const { selectTasks } = require('./scheduling.cjs');
const { git, commitExists } = require('./git.cjs');

const VALID_CASE_STATUSES = new Set(['PASS', 'FAIL', 'BLOCK']);

function tools({ config, db, load, save, display, service, plan, endpoint, connect, verifyComponents }) {
  const caseArray = {
    type: 'array',
    items: object({ id: string, status: string, summary: string }, ['id', 'status'])
  };

  return {
    start_session_run: tool(
      'Start a current-session delivery run from a saved draft without spawning background CLI agents.',
      object({ draftId: string, version: integer }, ['draftId', 'version']),
      async ({ draftId, version }) => {
        const { draft, draftVersion } = await service('requirements').call('get_draft', { draftId });
        requireThat(draftVersion === version, 'Draft changed, reload the saved version');
        require('./document-policy.cjs').verify(db,config,draft,draftId);
        const compiled = await plan(config, draft, undefined, endpoint, connect);
        const baseline = selectTasks(draft).draft;
        if(config.v3){
          requireThat(config.v3.workflow.execution!=='cli','此项目使用独立 CLI 执行');
          requireThat(baseline.tasks.length===1,'每个桌面会话只接一个任务。请选择一个独立任务，或通过 Runner 按依赖调度。');
        }
        const componentChecks = verifyComponents ? verifyComponents(baseline) : [];
        const runId = 'run-' + hash(json([draftId, version, compiled.planHash, 'session'])).slice(0, 24);
        const old = db.prepare('SELECT data FROM runs WHERE id=?').get(runId);
        if (old) return display(JSON.parse(old.data));

        const { order, revision, profile, requiredChecks, target, repository, planHash, policy } = compiled;
        const run = {
          id: runId,
          draftId,
          draftVersion: version,
          sessionMode: true,
          ...(config.v3 && {workflowSnapshot:structuredClone(config.v3)}),
          testOnly: false,
          revision,
          project: baseline.project,
          platform: baseline.platform,
          baseline,
          order,
          profile,
          endpoints: compiled.endpoints,
          contracts: compiled.contracts,
          requiredChecks,
          target,
          repository,
          ...(compiled.notApplicable && { notApplicable: compiled.notApplicable }),
          ...(compiled.modelRoles && { modelRoles: compiled.modelRoles }),
          planHash,
          settings: compiled.settings,
          policy,
          coverage: compiled.coverage,
          visualBaselines: compiled.visualBaselines,
          round: 1,
          decisions: [],
          attempts: 0,
          deadline: Date.now() + policy.maxMinutes * 60000,
          componentChecks,
          phase: 'develop',
          paused: false,
          qualityChecks: compiled.qualityChecks || [],
          preflightEvidence: [],
          excluded: compiled.excluded,
          autoDraftPR: false,
          units: Object.fromEntries(
            order.map(key => [
              key,
              {
                state: 'READY',
                repairs: 0,
                attempts: [],
                agent: 'current-session',
                execution: { mode: 'manual' }
              }
            ])
          ),
          jobs: {},
          evidence: []
        };
        save(run, 'SESSION_STARTED', { draftId, version, planHash });
        return display(run);
      }
    ),

    record_session_task: tool(
      'Record progress or completion for one task in a current-session run.',
      object(
        {
          runId: string,
          taskId: string,
          status: string,
          summary: string,
          files: { type: 'array', items: string },
          commit: string
        },
        ['runId', 'taskId', 'status']
      ),
      ({ runId, taskId, status, summary = '', files = [], commit }) => {
        const run = load(runId);
        requireThat(run.sessionMode === true, 'Only session runs support record_session_task');
        requireThat(run.phase === 'develop', 'Session run is not in develop phase');
        const unit = run.units?.[taskId];
        requireThat(unit, 'Unknown task unit: ' + taskId);
        requireThat(['RUNNING', 'PASS', 'FAIL'].includes(status), 'Status must be RUNNING, PASS, or FAIL');
        if (commit !== undefined) requireThat(SHA.test(commit), 'Invalid commit SHA');

        const task=run.baseline.tasks.find(t=>t.id===taskId);
        requireThat((task?.dependsOn||[]).every(dep=>run.units[dep]?.state==='PASS'),'请先完成依赖任务');
        requireThat(!run.paused&&!run.hold,'请先恢复暂停的任务');
        if(run.workflowSnapshot){
          requireThat(unit.state!=='PASS','该任务已完成，请提交候选');
          requireThat(status==='RUNNING'||unit.state==='RUNNING','请先领取任务');
          requireThat(files.every(file=>file && !file.includes('\\') &&
            !file.split('/').some(s=>!s||s==='.'||s==='..') &&
            task.paths.some(scope=>file===scope||file.startsWith(scope+'/'))),'记录的文件越过任务范围');
        }
        unit.state = status;
        if (commit) unit.commit = commit;
        if (status === 'PASS' || status === 'FAIL') {
          run.attempts = (run.attempts || 0) + 1;
          unit.attempts.push({
            id: randomUUID(),
            at: new Date().toISOString(),
            agent: 'current-session',
            state: status,
            result: {
              status,
              summary: String(summary || ''),
              files: Array.isArray(files) ? files : [],
              ...(commit ? { commit } : {})
            }
          });
        }
        save(run, 'SESSION_TASK_UPDATED', {
          unit: taskId,
          status,
          summary: String(summary || ''),
          ...(commit ? { commit } : {})
        });
        return display(run);
      }
    ),

    submit_session_candidate: tool(
      'Bind a local commit SHA and test results (PASS/FAIL/BLOCK) to advance a session run to awaiting_acceptance.',
      object(
        {
          runId: string,
          candidateSha: string,
          caseResults: caseArray,
          reviewSummary: string
        },
        ['runId', 'candidateSha', 'caseResults']
      ),
      async ({ runId, candidateSha, caseResults, reviewSummary = '当前会话自检与回归验证完成' }) => {
        const run = load(runId);
        requireThat(run.sessionMode === true, 'Only session runs support submit_session_candidate');
        requireThat(SHA.test(candidateSha), 'Invalid candidateSha');
        requireThat(config.repo, 'Project repository is required');
        requireThat(!run.paused&&!run.hold,'请先恢复暂停的任务');
        await commitExists(config.repo, candidateSha);
        requireThat(
          Object.values(run.units).every(u => u.state === 'PASS'),
          'All session tasks must be PASS before submitting candidate'
        );

        if(run.workflowSnapshot){
          requireThat(run.phase==='develop' && run.settings===require('./plan.cjs').settingsFor(config),'执行配置已变化或候选已提交');
          const base=run.baseline.baseSha;
          requireThat(candidateSha!==base && (await git(config.repo,['merge-base',base,candidateSha]))===base,'候选提交基线错误');
          const files=(await git(config.repo,['diff','--name-only','--no-renames','-z',base,candidateSha])).split('\0').filter(Boolean);
          requireThat(files.length && files.every(file=>run.baseline.tasks[0].paths.some(p=>file===p||file.startsWith(p+'/'))),'候选越过任务范围');
          run.candidateRef='refs/delivery/'+run.id+'/'+candidateSha;
          await git(config.repo,['update-ref',run.candidateRef,candidateSha]);
          run.sessionMode=false;
          run.candidateSha=candidateSha;
          run.phase=run.qualityChecks.length?'preflight':'test';
          run.retesting=true;
          save(run,'SESSION_CHECKS_QUEUED',{candidateSha});
          return display(run);
        }
        const expectedCases = run.baseline?.cases || [];
        const resultById = new Map();
        for (const item of caseResults) {
          requireThat(isRecord(item) && VALID_CASE_STATUSES.has(item.status), 'Invalid case status: ' + item?.status);
          const text = String(item.summary || '').trim();
          if (item.status === 'BLOCK' || item.status === 'FAIL') {
            requireThat(text.length > 0, `${item.id}: ${item.status} must include a non-empty summary`);
          }
          requireThat(!resultById.has(item.id)&&expectedCases.some(c=>c.id===item.id),'重复或未知的用例 '+item.id);
          resultById.set(item.id, { id: item.id, status: item.status, summary: text });
        }
        for (const test of expectedCases) {
          requireThat(resultById.has(test.id), 'Missing case result for ' + test.id);
        }

        const ref = 'refs/delivery/' + run.id + '/' + candidateSha;
        await git(config.repo, ['update-ref', ref, candidateSha]);
        run.candidateSha = candidateSha;
        run.candidateRef = ref;

        const rows = [...resultById.values()];
        const failed = rows.filter(r => r.status === 'FAIL');
        const blocked = rows.filter(r => r.status === 'BLOCK');
        const passed = rows.filter(r => r.status === 'PASS');
        const overallStatus = failed.length > 0 ? 'FAIL' : 'PASS';
        const checks = [...new Set([...(run.requiredChecks || []), ...expectedCases.map(c => c.check)])];

        run.evidence = checks.map(check => {
          const matchedCases = expectedCases
            .filter(c => c.check === check)
            .map(c => resultById.get(c.id));
          if (check === 'review') {
            return {
              version: VERSION,
              runId: run.id,
              project: run.project,
              platform: run.platform,
              check,
              status: overallStatus,
              summary: String(reviewSummary || '').trim() || '当前会话已完成核验',
              cases: []
            };
          }
          const checkFail = matchedCases.some(c => c.status === 'FAIL');
          return {
            version: VERSION,
            runId: run.id,
            project: run.project,
            platform: run.platform,
            check,
            status: checkFail ? 'FAIL' : overallStatus,
            summary: matchedCases.length
              ? `${matchedCases.filter(c => c.status === 'PASS').length}/${matchedCases.length} 条通过` +
                (matchedCases.some(c => c.status === 'BLOCK')
                  ? `，${matchedCases.filter(c => c.status === 'BLOCK').length} 条阻塞`
                  : '')
              : String(reviewSummary || '当前会话检查通过'),
            cases: matchedCases
          };
        });

        run.remainingMs = Math.max(0, (run.deadline || Date.now()) - Date.now());
        if (failed.length > 0) {
          run.phase = 'test';
          run.paused = true;
          run.hold = {
            stage: 'test',
            status: 'FAIL',
            message: `${failed[0].id}: ${failed[0].summary}`
          };
          save(run, 'SESSION_TEST_FAILED', { candidateSha, failed: failed.length });
        } else {
          run.phase = 'awaiting_acceptance';
          run.paused = false;
          run.hold = null;
          save(run, 'SESSION_READY_FOR_ACCEPTANCE', {
            candidateSha,
            passed: passed.length,
            blocked: blocked.length
          });
        }
        return display(run);
      }
    )
  };
}

module.exports = { tools };
