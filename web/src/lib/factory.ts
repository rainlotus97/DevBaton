import type { RunSummary, TaskRecord, WorkflowSnapshot } from '../types';
import { bi, labelPhase } from './i18n';

export const lanes = ['plan','build','verify','attention','end'] as const;
export type Lane = typeof lanes[number];
export type Group = 'all' | 'delivery' | 'checks' | 'attention';
export type FactoryItem = {
  key: string; id: string; kind: 'brief' | 'draft' | 'run' | 'tickets'; ticket?:TaskRecord; title: string;
  lane: Lane; role: number; label: string; checkOnly?: boolean;
  run?: RunSummary; progress?: number; stageProgress?: number; updatedAt?: string; version?: number;
  follows?: string[];
};

export function laneOf(run: RunSummary): Lane {
  if (run.phase === 'complete') return run.mergePending ? 'attention' : 'end';
  if (run.testingBase) return 'verify';
  if (run.paused || run.hold || run.reason || run.waiting?.manual?.length || run.waitingForCandidate ||
    ['PAUSED','AWAITING_ACCEPTANCE','WAITING_CANDIDATE'].includes(run.deliveryStatus || '') ||
    ['manual','awaiting_acceptance'].includes(run.phase)) return 'attention';
  if (run.waiting?.scheduled?.length || run.deliveryStatus === 'SCHEDULED' || run.phase === 'preflight') return 'plan';
  if (['develop','integrate'].includes(run.phase)) return 'build';
  if (['review','test','publish'].includes(run.phase)) return 'verify';
  return 'attention';
}

export function waitingForMerge(r?:RunSummary){
  return !!r?.mergePending&&r.mergeResult?.status==='waiting'&&!r.paused&&
    (!r.mergeResult.code||r.mergeResult.code==='CI_PENDING');
}
export function phaseLabel(run: RunSummary) {
  if (run.testingBase) return bi('验证开发前基线','Testing approved base');
  if (run.phase === 'complete') {
    if(waitingForMerge(run))
      return 'PR #'+run.pr?.number+bi(' · 等待合入',' · Pending merge');
    if(run.mergePending&&run.mergeResult?.code)return holdText(run);
    if(run.mergePending) return 'PR #'+run.pr?.number+' · '+(run.dualPassed?bi('待合入核对','Check merge'):bi('验收未通过','Checks blocked'));
    if(['merged','already-merged'].includes(run.mergeResult?.status||''))return bi('已合入','Merged');
    if (run.closed || run.decision?.action === 'closed') return bi('已终止','Closed');
    if (run.manualAccepted || run.deliveryStatus === 'ARCHIVED') return bi('已归档','Archived');
    return bi('运行结束','Finished');
  }
  if (run.phase === 'manual' && run.localCheckStatus === 'RUNNING') return bi('本地检查中','Checking locally');
  if (run.phase === 'manual' || run.phase === 'awaiting_acceptance') return labelPhase(run.phase);
  if (run.waitingForCandidate || run.deliveryStatus === 'WAITING_CANDIDATE') return bi('待提交候选','Awaiting candidate');
  if (run.waiting?.manual?.length) return bi('待放行','Awaiting start');
  if (run.deliveryStatus === 'AWAITING_ACCEPTANCE') return labelPhase('awaiting_acceptance');
  if (run.paused || run.reason || run.hold || run.deliveryStatus === 'PAUSED') return bi('已暂停','Paused');
  if (run.waiting?.scheduled?.length || run.deliveryStatus === 'SCHEDULED') return bi('已预约','Scheduled');
  return labelPhase(run.phase);
}

export function factoryItems({runs,drafts,briefs,tickets=[]}: Pick<WorkflowSnapshot,'runs'|'drafts'|'briefs'> & {tickets?:TaskRecord[]}) {
  const linked = new Set(drafts.map(d => d.briefId));
  const cards: FactoryItem[] = briefs.filter(b => !linked.has(b.id)).map(b => ({
    key: 'brief-' + b.id, kind: 'brief', id: b.id, title: b.title || b.planTitle || b.id,
    label: b.proposed ? bi('待确认提案','Proposed') : bi('需求讨论','Brief'), lane: 'plan', role: 0, updatedAt:b.updatedAt, version:b.version
  }));
  // A run keeps its own identity across retries. Only the first matching
  // delivery can take over a draft or its brief, never a test-only run.
  const pending = new Map(drafts.map(d => [d.id,d]));
  const fromBrief = (id?:string) => id ? ['brief-' + id] : [];
  for (const r of runs) {
    const checkOnly = r.testOnly || r.profile === 'candidate';
    const draft = !checkOnly && r.draftId && pending.get(r.draftId);
    let follows: string[] | undefined;
    if (draft && draft.version === r.draftVersion) {
      follows = ['draft-' + draft.id, ...fromBrief(draft.briefId)];
      pending.delete(draft.id);
    }
    const role = r.phase === 'review' ? 3 : r.testingBase || r.phase === 'test' || r.phase === 'preflight' ? 2 :
      ['develop','integrate'].includes(r.phase) ? 1 : 4;
    cards.push({key:'run-' + r.id, follows, kind:'run', id:r.id, run:r, title:r.title || r.id, lane:laneOf(r), role, checkOnly,
      label:(r.simulation ? bi('演练 · ','Simulation · ') : '') + phaseLabel(r)});
  }
  for (const d of pending.values()) {
    cards.push({key:'draft-' + d.id, follows:fromBrief(d.briefId), kind:'draft', id:d.id, title:d.title || d.id,
      lane:'plan', role:0, label:bi('待排期','Pending') + ' · v' + d.version, updatedAt:d.updatedAt, version:d.version});
  }
  for(const ticket of tickets) {
    if(ticket.draftId)continue;
    const lane:Lane = ticket.status==='doing'?'build':ticket.status==='verify'?'attention':ticket.status==='done'?'end':'plan';
    const label = lane==='build'?bi('处理中','In progress'):lane==='attention'?bi('待验收','Needs review'):
      lane==='end'?bi('已完成','Done'):bi('待开始','To do');
    cards.push({key:'tickets-'+ticket.taskId,id:ticket.taskId,kind:'tickets',ticket,title:ticket.title || ticket.note || ticket.taskId,
      label,lane,role:lane==='plan'?0:lane==='build'?1:lane==='attention'?2:4,updatedAt:ticket.updatedAt,version:ticket.version});
  }
  return cards;
}

export function inGroup(card: FactoryItem, group: Group) {
  if (group === 'attention') return card.lane === 'attention';
  if (group === 'checks') return !!card.checkOnly;
  return group === 'all' || !card.checkOnly;
}

export type UnitCard = FactoryItem & {
  unitId?:string; before:string[]; after:string[]; unmet:string[]; worker?:string; invalid?:boolean;
};
export const identityOf=(c:UnitCard)=>c.unitId||c.id;

// Keep run identity for evidence queries; node IDs are only unique within one revision.
export function unitCards(parent:FactoryItem,tasks:import('../types').DraftTask[],units?:import('../types').RunDetail['units']):UnitCard[]{
  const byId=new Map(tasks.map(t=>[t.id,t]));
  if (byId.size!==tasks.length) return [];
  const after=new Map<string,string[]>(),pending=new Map<string,number>();
  for(const task of tasks){
    const deps=[...new Set(task.dependsOn||[])];
    pending.set(task.id,deps.length);
    for(const dep of deps){
      const rows=after.get(dep)||[];
      rows.push(task.id);after.set(dep,rows);
    }
  }
  // Kahn's algorithm also excludes descendants of missing/circular references.
  const ordered=tasks.filter(t=>pending.get(t.id)===0).map(t=>t.id);
  for(const key of ordered)for(const id of after.get(key)||[]){
    const count=pending.get(id)!-1;
    pending.set(id,count);
    if(!count)ordered.push(id);
  }
  return tasks.map(t=>{
    const before=[...new Set(t.dependsOn||[])], invalid=pending.get(t.id)!>0;
    const unmet=before.filter(id=>units?.[id]?.state!=='PASS'||!byId.has(id));
    const unit=units?.[t.id], state=unit?.state;
    let lane:Lane='plan', label=bi('待启动','Planned');
    if(invalid){lane='attention';label=bi('依赖异常','Invalid dependencies')}
    else if(parent.run?.buildDecisions?.returned.includes(t.id)){lane='attention';label=bi('待返修 ','Rework ')+t.id}
    else if(state==='PASS'){lane='end';label=bi('已完成','Complete')}
    else if(['FAIL','HELD','BLOCKED','FAILED'].includes(state||'')){lane='attention';label=state==='HELD'?bi('待处理','On hold'):bi('失败','Failed')}
    else if(unmet.length)label=bi('等待 ','Waiting for ')+unmet.join(' · ');
    else if(state==='RUNNING'){lane='build';label=bi('运行中','Running')}
    else if(state==='READY')label=bi('就绪','Ready');
    else if(state)label=state;
    return {...parent,key:parent.key+'#'+encodeURIComponent(t.id),unitId:t.id,worker:unit?.agent||t.agent,
      before,after:after.get(t.id)||[],unmet,invalid,title:t.title||t.id,lane,label};
  });
}

export function laneWindow<T>(list:T[],page:number,capacity:number){
  const cap=Math.max(1,Math.floor(capacity));
  const pages=Math.max(1,Math.ceil(list.length/cap));
  const current=Math.min(pages-1,Math.max(0,Math.floor(page)));
  return {pages,current,rows:list.slice(current*cap,(current+1)*cap)};
}

export type FactoryPreferences={lanes:boolean;focus:string;flow:string;running:boolean;pages:Record<string,number>};
export function factoryPreferences(key:string):FactoryPreferences {
  const initial={lanes:false,focus:'',flow:'',running:false,pages:{}};
  try {
    const data=JSON.parse(localStorage.getItem(key)||'{}');
    return {lanes:data.lanes===true,focus:typeof data.focus==='string'?data.focus:'',flow:typeof data.flow==='string'?data.flow:'',
      running:data.running===true,pages:Object.fromEntries(Object.entries(data.pages||{}).filter(([,n])=>Number.isSafeInteger(n)&&Number(n)>=0)) as Record<string,number>};
  }catch{return initial}
}

// A hold is an attribute of the current stage. Preserve it until the run
// supplies a newer phase. Implementation PASS is not a deployment receipt.
export const stages=['plan','build','test','review','delivery'] as const;
export function stageOf(c:UnitCard):typeof stages[number]|'history'{
  const r=c.run;
  if(c.unitId){
    if(c.lane==='end')return 'history';
    return c.lane==='build'||c.lane==='attention'&&!c.invalid?'build':'plan';
  }
  if(c.lane==='end'){
    const d=r?.buildDecisions;
    if(d?.returned.length&&d.archived+d.replaced+d.returned.length===d.total)return 'build';
    if(d&&d.total>0&&d.archived+d.replaced===d.total)return 'history';
    if(r&&!r.manualAccepted&&r.deliveryStatus!=='ARCHIVED'&&!r.closed&&
      ['merged','already-merged'].includes(r.mergeResult?.status||''))return 'delivery';
    return 'history';
  }
  if(r?.testingBase)return 'test';
  if(r&&c.lane!=='plan'){
    if(r.phase==='review')return 'review';
    if(r.phase==='test')return 'test';
    if(['develop','integrate'].includes(r.phase))return 'build';
    if(['publish','complete','manual','awaiting_acceptance'].includes(r.phase))return 'delivery';
  }
  if(c.ticket?.status==='verify')return 'delivery';
  return c.lane==='build'?'build':c.lane==='verify'?'test':'plan';
}
// Only fold obsolete snapshots when the runner confirms it has no work in flight.
export function shelved(c:FactoryItem){
  const r=c.run;
  return !!r?.paused&&(r.reason||r.hold?.code)==='PLAN_CHANGED'&&r.active?.length===0;
}
export function buildLabel(c:UnitCard){
  const d=c.run?.buildDecisions;
  if(d?.returned.length)return bi('待体验 ','Awaiting trial ')+(d.total-d.returned.length-d.archived-d.replaced)+' / '+d.total;
  if(d?.archived)return bi('已归档 ','Archived ')+d.archived+'/'+d.total+bi(' · 待体验',' · Try build');
  return bi('已合入 · 待体验','Merged · Try build');
}
export function activeWork(c:UnitCard){
  return !c.run?.paused&&!c.run?.hold&&(c.lane==='build'||c.lane==='verify');
}
export function holdText(run?:RunSummary){
  if(!run)return '';
  if(run.mergePending&&run.mergeResult?.code){
    const blockers:Record<string,string>={
      CI_FAILED:bi('CI 未通过，查看检查记录','CI failed · View checks'),
      REVIEW_REQUIRED:bi('等待独立评审','Review required'),
      CHECK_UNAVAILABLE:bi('暂时无法读取检查结果','Checks unavailable'),
      PR_CHANGED:bi('PR 有更新，需重新验证','PR changed · Retest'),
      MERGE_AUTHORIZATION_REQUIRED:bi('缺少合入授权','Merge authorization required')
    };
    return blockers[run.mergeResult.code]||run.message||run.mergeResult.code;
  }
  const reason=run.hold?.code||run.reason;
  if(reason==='PLAN_CHANGED')return bi('计划已更新，需重新核对','Plan changed · recheck required');
  if(reason==='REVIEW')return bi('等待评审，请查看检查记录','Review pending · inspect checks');
  if(reason==='UNAVAILABLE')return bi('执行环境不可用，请查看检查记录','Environment unavailable · inspect checks');
  if(reason==='PICK_TAKEOVER')return bi('需重新核对目标分支与冲突','Check target and conflicts');
  if(reason==='QUOTA')return bi('模型额度不足，请检查执行器','Quota reached · check provider');
  return run.hold?.message||run.message||run.digest?.blockers?.[0]||reason||'';
}
