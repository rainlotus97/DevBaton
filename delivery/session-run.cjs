'use strict';
const { randomUUID } = require('node:crypto');
const { SHA, hash, json, requireThat, isRecord } = require('./protocol.cjs');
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
          coverage: compiled.coverage, sourceCards:compiled.sourceCards, testCoverage:compiled.testCoverage,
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
          usage: object({input:integer,output:integer,cacheRead:integer,model:string},['input','output']),
          files: { type: 'array', items: string },
          commit: string
        },
        ['runId', 'taskId', 'status']
      ),
      ({ runId, taskId, status, summary = '', files = [], commit, usage }) => {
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
        if (usage) requireThat(status!=='RUNNING' && unit.state==='RUNNING' &&
          [usage.input,usage.output,usage.cacheRead??0].every(n=>Number.isSafeInteger(n)&&n>=0) &&
          Number.isSafeInteger(usage.input+usage.output) && (usage.cacheRead??0)<=usage.input &&
          (!usage.model||usage.model.length<=128),'仅完成一次任务时可记录本次桌面实报用量，缓存必须计入输入');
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
              ...(usage && {context:{provider:'desktop',model:usage.model,source:'desktop',
                tokens:{input:usage.input,output:usage.output,cacheRead:usage.cacheRead??0}}}),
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
      'Queue checks for the actual commit. Session reports are diagnostic only and cannot replace independent review.',
      object(
        {
          runId: string,
          candidateSha: string,
          caseResults: caseArray,
          proofs:{type:'array',maxItems:12,items:object({caseId:string,sourceId:string},['caseId','sourceId'])},
          reviewSummary: string
        },
        ['runId', 'candidateSha', 'caseResults']
      ),
      async ({ runId, candidateSha, caseResults, proofs=[], reviewSummary = '当前会话自检与回归验证完成' }) => {
        const run = load(runId);
        requireThat(run.sessionMode === true, 'Only session runs support submit_session_candidate');
        requireThat(SHA.test(candidateSha), 'Invalid candidateSha');
        requireThat(config.repo, 'Project repository is required');
        requireThat(!run.paused&&!run.hold,'请先恢复暂停的任务');
        const before=json(run);
        const ensureCurrent=()=>requireThat(json(load(runId))===before,'会话进度已变化，请刷新再提交');
        await commitExists(config.repo, candidateSha);
        requireThat(
          Object.values(run.units).every(u => u.state === 'PASS'),
          'All session tasks must be PASS before submitting candidate'
        );

        requireThat(run.phase==='develop' && run.settings===require('./plan.cjs').settingsFor(config),'执行配置已变化或候选已提交');
        // Older clients send self-reported verdicts. Keep failure information,
        // but never manufacture QA, review or build evidence from those rows.
        if(caseResults.length){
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

          run.sessionReport={cases:[...resultById.values()],summary:String(reviewSummary).slice(0,2000)};
          const failed=run.sessionReport.cases.find(row=>row.status==='FAIL');
          if(failed){
            run.paused=true;
            run.hold={stage:'develop',status:'FAIL',message:failed.id+': '+failed.summary};
            ensureCurrent();
            save(run,'SESSION_TEST_FAILED',{candidateSha,caseId:failed.id});
            return display(run);
          }
        }
        for(const unit of Object.values(run.units)){
          if(unit.commit)requireThat(await git(config.repo,['merge-base',unit.commit,candidateSha])===unit.commit,
            '候选没有包含已记录的任务提交');
        }
        const base=run.baseline.baseSha;
        requireThat(candidateSha!==base && (await git(config.repo,['merge-base',base,candidateSha]))===base,'候选提交基线错误');
        const files=(await git(config.repo,['diff','--name-only','--no-renames','-z',base,candidateSha])).split('\0').filter(Boolean);
        const scopes=run.baseline.tasks.flatMap(task=>task.paths);
        requireThat(files.length && files.every(file=>scopes.some(p=>file===p||file.startsWith(p+'/'))),'候选越过任务范围');
        // Only the local operator collector can issue a receipt. A session
        // report, CLI output or caller-provided assertion never counts here.
        if(proofs.length){
          const {attach,proofState}=require('./review-evidence.cjs');
          const target={...run,candidateSha,reviewSupplements:[]};
          for(const {caseId,sourceId} of proofs){
            attach(target,require('./local-proof.cjs').readProof(config,target,sourceId,caseId));
          }
          run.reviewSupplements=target.reviewSupplements;
          run.reviewedFacts={sha:candidateSha,keys:proofState(target).keys};
        }
        run.candidateRef='refs/delivery/'+run.id+'/'+candidateSha;
        await git(config.repo,['update-ref',run.candidateRef,candidateSha]);
        if(!run.workflowSnapshot)run.legacyLocalOnly=true;
        ensureCurrent();
        // Manual editing consumes no runner time. Start the frozen time budget
        // once at handoff, never when resuming, retesting or repairing.
        run.deadline=Date.now()+run.policy.maxMinutes*60000;
        run.sessionMode=false;
        // A report is optional. Bind the handoff itself to the candidate, even
        // when the caller deliberately left the case results for real QA.
        run.sessionCandidate=candidateSha;
        run.candidateSha=candidateSha;
        run.phase=run.qualityChecks.length?'preflight':'test';
        run.retesting=true;
        save(run,'SESSION_CHECKS_QUEUED',{candidateSha});
        return display(run);
      }
    )
  };
}

module.exports = { tools };
