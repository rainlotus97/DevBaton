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

export function phaseLabel(run: RunSummary) {
  if (run.testingBase) return bi('验证开发前基线','Testing approved base');
  if (run.phase === 'complete') {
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
