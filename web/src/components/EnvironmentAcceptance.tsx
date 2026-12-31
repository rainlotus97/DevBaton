import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {studioCall} from './QuickDiscussion';
import '../styles/acceptance.css';

type Props={onTask?:(id?:string)=>void;projectId:string;runId:string;taskId?:string;close:()=>void;archive?:boolean;receipt?:string};
type Evidence={
  commit?:string; sourceSha?:string; digest?:string; smoke?:string; pr?:number; environment?:string;
};
type Archive={
  build:string; rounds:number; originalPr?:number; actor?:string; at?:string; trialAt?:string;
  evidence?:Evidence; revision?:string; planHash?:string;
  cases?:{id:string;expected?:string;status?:string}[];
  checks?:{check:string;status:string;summary?:string}[];
  history?:{receipt:string;build:string;feedback?:string}[];
};
type Overview={
  title?:string;phase?:string;paused?:boolean;done:number;total:number;preview?:boolean;candidate?:string;
  pr?:number;merged?:boolean;blocker?:string;
  checks:{name:string;status:string}[];cases:{id:string;expected:string;status:string}[];caseCount:number;
};
type Result={
  summary?:Overview;
  runId?:string; taskId?:string; tasks?:{id:string;title:string;status?:string}[];
  presentation?:'external'|'desktop'; desktopPlatform?:'darwin'|'win32'|'linux'; trialHint?:string; suggestedTask?:string;
  progress?:{total:number;remaining:number;nextTaskId?:string;experienced:boolean};
  verified:boolean; build?:string; receipt?:string; version?:number; url?:string; round?:number;
  status:string; trial?:boolean; previous?:string; error?:string;
  evidence?:Evidence; archive?:Archive;
  decisionId?:string;
  repair?:{count:number;feedback?:string;owner?:string;round?:number;status?:string;reason?:string;canResume?:boolean};
};
type Member={id:string;title:string;version:number;status:string;cases:{id:string;expected:string;status:string}[]};
type Group={id:string;title:string;platform:string;path:string;canBatch:boolean;members:Member[]};
type Grouped={verified:boolean;build:string;receipt:string;groups:Group[]};
const outstanding=(m:Member)=>['待体验','已体验'].includes(m.status);
function sameBuild(data:Grouped,row:Result){
  return data.verified&&data.receipt===row.receipt&&data.build===row.build;
}
function exclusion(g:Group,m:Member){
  if(!outstanding(m))return m.status;
  if(!g.path)return '未指定体验路径，逐项验收';
  if(!m.cases.length)return '缺少用例，逐项验收';
  if(m.cases.some(c=>c.status!=='PASS'))return '检查未通过或已失效';
  return g.canBatch?'':'同组检查不完整，逐项验收';
}
type Action='batch'|'open'|'trial'|'archive'|'confirm'|'return'|'resume'|'next';

function pendingTask(result?:Result){
  const p=result?.progress;
  if(p&&p.total>1&&p.remaining>0&&p.nextTaskId!==result?.taskId)return p.nextTaskId;
}
function hasExperience(result?:Result){
  return !!result?.progress&&result.progress.total>1&&result.progress.experienced===true;
}

const icons={
  left:'m14 6-6 6 6 6',exit:'M6 6l12 12M6 18 18 6',back:'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 6 6v2',
  tick:'m5 12 4 4 10-10',open:'M14 4h6v6m0-6L10 14M11 5H4v15h15v-7',
  proof:'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h5',
  screen:'M3 4h18v13H3z M12 17v3m-4 0h8',next:'m9 6 6 6-6 6',
  copy:'M9 9h11v11H9z M5 15H3V3h12v2',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  retry:'M20 10a8 8 0 1 0-1 7M20 4v6h-6'
};
function Glyph({name}:{name:keyof typeof icons}){
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>;
}

function environmentURL(value?:string){
  if(!value)return;
  try{
    const url=new URL(value);
    if(url.username||url.password||url.origin===location.origin)return;
    if(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port)return url;
  }catch{}
}
function readTheme(){
  const active=document.querySelector<HTMLElement>('.fb-root')?.dataset.appearance;
  if(active)return active;
  try{return localStorage.getItem('devbaton.factory.theme')||localStorage.getItem('devbaton.theme')||'auto'}
  catch{return 'auto'}
}
function EvidencePane({result:r}:{result:Result}){
  const item=r.archive;
  const data=item?.evidence||r.evidence;
  return <div className="ea-reading" tabIndex={0}>
    {item&&<div className="ea-banner">
      <strong data-testid="archive.state">已归档</strong>
      <span>构建 <b data-testid="archive.build">{item.build}</b></span>
      <span>共 <b data-testid="archive.rounds">{item.rounds}</b> 轮</span>
      <span>原始 PR #<b data-testid="archive.originalPr">{item.originalPr??'—'}</b></span>
      {item.actor&&<span>验收人 {item.actor}</span>}
      {item.at&&<time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>}
    </div>}
    <h3>部署凭据</h3>
    <dl>
      <dt>构建编号</dt><dd data-testid="evidence.build">{item?.build||r.build||'—'}</dd>
      <dt>验收环境</dt><dd>{data?.environment||'—'}</dd>
      <dt>冒烟测试</dt><dd>{data?.smoke||'—'}</dd>
      <dt>变更请求</dt><dd>{data?.pr?'#'+data.pr:'—'}</dd>
      <dt>候选提交</dt><dd><code>{data?.sourceSha||'—'}</code></dd>
      <dt>合入提交</dt><dd><code>{data?.commit||'—'}</code></dd>
      <dt>产物摘要</dt><dd><code>{data?.digest||'—'}</code></dd>
      {item?.trialAt&&<><dt>体验时间</dt><dd>{new Date(item.trialAt).toLocaleString()}</dd></>}
      {item?.planHash&&<><dt>计划指纹</dt><dd><code>{item.planHash}</code></dd></>}
    </dl>
    {!item&&!!r.summary?.checks.length&&<><h3>检查结果</h3>{r.summary.checks.map(check=><p key={check.name}><b>
      {checkTitles[check.name]||check.name}</b> {states[check.status]||'未验证'}</p>)}</>}
    {!item&&!!r.summary?.cases.length&&<><h3>验收用例</h3>{r.summary.cases.map(c=><p key={c.id}><b>
      {c.id} · {states[c.status]||'未验证'}</b> {c.expected}</p>)}</>}
    {!!item?.checks?.length&&<><h3>检查结果</h3>{item.checks.map((check,i)=><p key={i}><b>{check.check} · {check.status}</b> {check.summary}</p>)}</>}
    {!!item?.cases?.length&&<><h3>验收用例</h3>{item.cases.map((c,i)=><p key={i}><b>{c.id} {c.status}</b> {c.expected}</p>)}</>}
    {!!item?.history?.length&&<><h3>各轮记录</h3>{item.history.map((record,i)=><p key={i}>
      <b>第 {i+1} 轮 · 构建 {record.build}</b> {record.feedback}
    </p>)}</>}
  </div>;
}

const states:Record<string,string>={PASS:'通过',FAIL:'未通过',STALE:'已过期',NOT_RUN:'未执行',
  INVALID:'证据不完整',NOT_APPLICABLE:'不适用',BLOCK:'已阻塞',CONFLICT:'有冲突',PENDING:'等待中',REVIEW:'待复核'};
const checkTitles:Record<string,string>={build:'构建',standards:'项目规范',performance:'性能',memory:'内存',api:'接口契约',functional:'功能测试',qa:'独立测试',review:'代码评审',visual:'视觉对比',night:'深色对比',quality:'代码质量'};
function readiness(status:string,s?:Overview){
  if(s?.preview)return {title:'当前是隔离预览',hint:'可以查看任务和已有证据。要体验真实构建，请切换到已部署的项目。'};
  if(status==='暂无归档')return {title:status,hint:'这个任务还没有已确认的体验记录。完成构建体验后可以在这里查看归档。'};
  if(status==='版本不符'||status.includes('冲突'))return {title:'构建版本已变化',hint:'请重新核对当前部署和合入提交。旧页面中的操作不会写入新构建。'};
  if(s?.blocker)return {title:s.paused?'交付已暂停':'等待处理',hint:s.blocker};
  if(s?.total&&s.done<s.total)return {title:'开发任务还在进行',hint:'完成剩余任务并通过检查后才能合入。可以先核对本轮验收用例。'};
  if(s&&!s.merged){
    if(s.phase==='review')return {title:'等待代码评审',hint:'评审仍在进行。通过仓库检查并完成合入后，才能核对部署。'};
    if(s.phase==='test')return {title:'正在验证候选版本',hint:'完成测试后将进入独立评审。当前可查看已收到的检查记录。'};
    if(!s.candidate)return {title:'等待候选提交',hint:'完成开发后提交候选版本，以便验证此次改动。'};
    return {title:s.pr?'等待 PR 合入':'等待发布',hint:s.pr?'核对仓库审批和持续集成结果，合入后再验证部署。':'需要可追溯的合入记录。请核对这次交付的发布方式与授权。'};
  }
  if(status==='未配置验收环境')return {title:'需要接入验收环境',hint:'在项目配置中添加验收环境地址，让工作台核对部署版本、构建产物和运行状态。'};
  if(status==='冒烟失败')return {title:'运行检查未通过',hint:'请检查验收服务的健康状态，恢复后再核对当前构建。'};
  return {title:status,hint:'请检查验收服务是否在线，并确认部署的是当前合入版本。'};
}

function TrialGuide({result,link,trial,opened,launch}:{
  result:Result;link?:URL;trial:boolean;opened:boolean;launch:()=>void
}){
  const proof=result.evidence;
  const cases=result.summary?.cases||[];
  const desktop=result.presentation==='desktop';
  const platform=desktop&&result.desktopPlatform?({darwin:'macOS',win32:'Windows',linux:'Linux'})[result.desktopPlatform]:'桌面';
  const reuse=hasExperience(result)&&!trial;
  const recordLabel=reuse?'核对已有体验':'核对体验记录';
  return <div className="ea-guide">
    <div className="ea-steps">
      <h3>如何验收</h3>
      <ol>
        <li data-done={trial}>
          <i>{trial?<Glyph name="tick"/>:1}</i>
          <div><strong>{desktop?'体验 '+platform+' 应用':reuse?'核对本项功能':'打开合入版本'}</strong>
            <p>{desktop?'请从新标签页安装或启动应用，在实际应用中操作。仅浏览安装页无法完成验收。':
              reuse?'你已体验过这个构建。请对照本项用例检查结果，必要时可重新打开体验页。':
              <>新标签页显示{proof?.pr?' PR #'+proof.pr+' ':''}合入时的版本，界面可能与当前工作台不同。</>}</p>
            {link?<a className={opened||trial||reuse?'':'ea-primary'} href={link.href} target="_blank" rel="noopener noreferrer"
              data-testid="trial.external" onClick={launch}>{desktop?'打开 '+platform+' 安装与启动页':opened||trial||reuse?'重新打开体验页':'在新标签页体验'}<Glyph name="open"/></a>:
              <p className="ea-error">无法打开体验页，请核对本机验收环境地址。</p>}
          </div>
        </li>
        <li data-done={trial}><i>{trial?<Glyph name="tick"/>:2}</i>
          <div><strong>{trial?'已核对体验记录':reuse?'核对已有体验':'完成体验并返回'}</strong>
            <p>{trial?'记录已匹配当前构建。':desktop?'由应用回传本机体验凭据后，点击「'+recordLabel+'」。未接入应用回执时无法归档。':
              reuse?'点击下方「核对已有体验」，只核对本项记录，归档仍需你确认。':
              '在体验页点击「完成本次体验」，再回到这里点击「核对体验记录」。'}</p>
          </div>
        </li>
        <li><i>3</i><div><strong>决定这项任务是否通过</strong>
          <p>符合预期就确认归档。如有问题或无法体验，可直接打回并填写反馈。</p>
        </div></li>
      </ol>
    </div>
    <section className="ea-goal" tabIndex={0} aria-label="本项验收内容">
      <h3>体验重点</h3>
      <p>{result.trialHint||(desktop?'在 '+platform+' 应用中操作这项功能，核对实际结果。':'在体验页操作这项功能，核对实际结果。自动检查的细节可在「验收证据」中查看。')}</p>
      {!!cases.length&&<><h4>验收用例 <small>{result.summary?.caseCount}</small></h4>
        {cases.map(c=><div key={c.id}><code>{c.id}</code><span>{c.expected}</span></div>)}
        {(result.summary?.caseCount||0)>cases.length&&<small>显示前 {cases.length} 条用例</small>}
      </>}
    </section>
  </div>;
}

type PendingProps={
  projectId:string;runId:string;status:string;result?:Result;error:string;busy:boolean;
  close:()=>void;refresh:()=>void;choose:(task:{id:string;title:string})=>void;
};
function Pending({projectId,runId,status,result,error,busy,close,refresh,choose}:PendingProps){
  const [cases,showCases]=useState(false);
  const [query,filter]=useState('');
  const [copyState,setCopy]=useState('');
  const s=result?.summary;
  const pick=!!result?.tasks?.length;
  const archived=status==='选择归档';
  const settled=(task:{status?:string})=>['已归档','已打回','反馈待同步'].includes(task.status||'');
  const remaining=result?.tasks?.filter(t=>!settled(t)).length;
  const tasks=result?.tasks?.filter(t=>(t.id+' '+t.title).toLowerCase().includes(query.trim().toLowerCase()));
  const rank=(task:{id:string;status?:string})=>task.id===result?.suggestedTask?-1:Number(settled(task));
  if(!archived)tasks?.sort((a,b)=>rank(a)-rank(b));
  const waiting=busy&&!result;
  const unconfigured=status==='未配置验收环境'&&!s?.preview;
  const environment=s?.preview?'隔离预览':unconfigured?'未配置':archived?'查看归档':s?.merged?status:'等待部署';
  const {title,hint}=error?{title:status,hint:error}:readiness(status,s);
  const details=s?.checks||[];
  const applicable=details.filter(c=>c.status!=='NOT_APPLICABLE');
  const passed=details.filter(c=>c.status==='PASS').length;
  const items=cases?s?.cases||[]:details;
  const checkLabel=applicable.length?passed+' / '+applicable.length+' 通过':details.length?'不适用':'等待结果';
  const tasksDone=!!s?.total&&s.done===s.total;
  const stages=[
    {label:'开发任务',done:tasksDone,value:s?.total?s.done+' / '+s.total:'等待任务'},
    {label:'验证与评审',done:!!details.length&&passed===applicable.length,value:checkLabel},
    {label:'合入',done:s?.merged,value:s?.pr?'PR #'+s.pr+(s.merged?' · 已合入':''):'暂无记录'},
    {label:'验收环境',done:pick&&!archived,value:pick&&result?.build?'构建 '+result.build:environment}
  ];
  const current=!s||pick?-1:s.merged?3:stages.findIndex(stage=>!stage.done);
  const copy=async()=>{
    const text=[projectId+' · '+(s?.title||runId),runId,s?.candidate,s?.pr&&'PR #'+s.pr,hint,
      unconfigured&&'acceptanceEnvironment · 本机 HTTP 服务（127.0.0.1） · /manifest、/artifact、/health、/trial',
      ...details.map(c=>(checkTitles[c.name]||c.name)+' · '+(states[c.status]||c.status))].filter(Boolean).join('\n');
    try{await navigator.clipboard.writeText(text);setCopy('已复制')}
    catch{setCopy('复制失败')}
  };
  return <div className="ea-overview" data-testid="accept.overview" aria-busy={busy}>
    <div className="ea-overview-head">
      <span><Glyph name="screen"/>最终验收</span>
      <span className="ea-project">{projectId}</span>
      <span className="ea-space"/>
      <button className="ea-icon" type="button" data-testid="accept.exit" aria-label="退出验收" onClick={close}><Glyph name="exit"/></button>
    </div>
    {waiting?<div className="ea-wait" role="status"><Glyph name="retry"/>正在核对本轮交付</div>:<>
      <div className="ea-overview-body">
        <div className="ea-flow">
          <h2 title={s?.title}>{s?.title?.replace(/^DevBaton 桌面软件工厂 · /,'')||'交付进度'}</h2>
          {s?.candidate&&<code title={s.candidate}>{s.candidate.slice(0,10)}</code>}
          <ol>{stages.map((stage,i)=><li key={stage.label} data-state={stage.done?'done':i===current?'current':'waiting'}>
            <i>{stage.done?<Glyph name="tick"/>:i+1}</i>
            <span>{stage.label}</span><small data-testid={i===0?'accept.progress':undefined}>{stage.value}</small>
          </li>)}</ol>
        </div>
        <div className="ea-decision">
          {pick?<><h3>{archived?'查看任务归档':remaining?'选择一项开始验收':'本轮任务均已处理'}</h3>
            {!archived&&<p>{remaining?'先看体验重点，再打开合入版本。确认归档或打回只影响所选任务。':'选择任务查看归档或返修进度。'}</p>}
            <label className="ea-search"><Glyph name="search"/><input data-testid="accept.taskFilter" aria-label="搜索任务"
              value={query} onChange={e=>filter(e.target.value)} placeholder="任务名称或编号"/></label>
            <div className="ea-results ea-task-list">
              {tasks?.map(t=><button type="button" key={t.id} disabled={busy} onClick={()=>choose(t)}>
                <code>{t.id}</code><span>{t.id===result?.suggestedTask&&<em>建议先验</em>}{t.title}</span>{!archived&&<b data-open={!settled(t)}>{t.status||'待体验'}</b>}<Glyph name="next"/></button>)}
              {!tasks?.length&&<p>未找到匹配的任务</p>}
            </div>
          </>:<>
            <h3>{title}</h3>
            <p className="ea-hint">{hint}</p>
            {unconfigured&&title!=='需要接入验收环境'&&<p>要体验合入后的版本，请在项目配置中接入本地验收服务。</p>}
            {unconfigured&&s?.merged&&<p className="ea-config"><code>acceptanceEnvironment</code> · 本机 HTTP 服务</p>}
            {s&&<><div className="ea-sections" role="group" aria-label="查看本轮证据">
              <button type="button" aria-pressed={!cases} onClick={()=>showCases(false)}>检查记录 <small>{details.length}</small></button>
              <button type="button" data-testid="accept.cases" aria-pressed={cases} onClick={()=>showCases(true)}>验收用例 <small>{s.caseCount}</small></button>
            </div>
            <div className="ea-results" tabIndex={0}>
              {items.map(item=>{
                const isCase='id' in item;
                return <div key={isCase?item.id:item.name}>
                  {isCase&&<code>{item.id}</code>}
                  <span>{isCase?item.expected:checkTitles[item.name]||item.name}</span>
                  <b data-state={item.status}>{states[item.status]||'未验证'}</b>
                </div>;
              })}
              {cases&&s.caseCount>items.length&&<p>显示前 {items.length} 条用例</p>}
              {!items.length&&<p>{cases?'这项交付还没有关联的验收用例。':'尚未收到本轮检查结果。'}</p>}
            </div></>}
          </>}
        </div>
      </div>
      <div className="ea-overview-foot">
        <span data-testid="accept.status" className="ea-status" role="status"><i/>{s?.preview?'隔离预览':status}</span>
        {pick&&!archived&&<small>还有 {remaining} / {result?.tasks?.length} 项待验收</small>}
        <span className="ea-space"/>
        {!pick&&<button type="button" onClick={copy}><Glyph name="copy"/>{copyState||'复制核对信息'}</button>}
        <button type="button" className={pick?'':'ea-primary'} disabled={busy} onClick={()=>{setCopy('');refresh()}}>
          <Glyph name="retry"/>{busy?'核对中':'重新核对'}</button>
      </div>
    </>}
  </div>;
}

// Remount on scope changes so no pending action can follow the user into another run.
export function EnvironmentAcceptance(props:Props){
  return <Acceptance key={JSON.stringify([props.projectId,props.runId,props.taskId,props.archive,props.receipt])} {...props}/>;
}

function Acceptance({onTask,projectId,runId,taskId,close,archive,receipt}:Props){
  const [result,setResult]=useState<Result>();
  const [data,setData]=useState<Grouped>();
  const [query,filter]=useState('');
  const [selection,select]=useState<string[]>([]);
  const [checked,setChecked]=useState(false);
  const [choice,setChoice]=useState<{id:string;title?:string}|undefined>(taskId?{id:taskId}:undefined);
  const [opened,setOpened]=useState(false);
  const [fromList,markList]=useState(false);
  const [lastArchived,setLastArchived]=useState<string>();
  const [guarded,guard]=useState(false);
  const [error,setError]=useState('');
  const [action,setAction]=useState<Action>();
  const [evidence,inspect]=useState(!!archive);
  const [writing,write]=useState(false);
  const [note,edit]=useState('');
  const [theme]=useState(readTheme);
  const [navHeight,setNavHeight]=useState<number>();
  const area=useRef<HTMLDivElement>(null);
  const frame=useRef<HTMLIFrameElement>(null);
  const active=useRef(0);
  const inFlight=useRef(false);
  const ready=result?.verified===true&&!!result.receipt&&!!result.taskId&&result.version!=null;
  const link=ready?environmentURL(result?.url):undefined;
  const decided=!!result?.archive||result?.status==='已归档'||result?.status==='已打回';
  const conflict=error.includes('决定冲突')?'决定冲突':error.includes('版本冲突')?'版本冲突':'';
  const status=conflict||result?.status||(error?'读取失败':'正在核对环境');
  const eligible=!!ready&&!decided&&!conflict&&['待体验','已体验'].includes(status);
  const trial=eligible&&result?.trial===true&&status==='已体验';
  const immersive=!!(eligible||decided);
  const external=result?.presentation==='external'||result?.presentation==='desktop';
  const progress=result?.progress;
  const nextTask=!archive&&pendingTask(result);
  const reuse=hasExperience(result)&&!trial;
  const canList=immersive&&(fromList||(!archive&&(result?.summary?.total||0)>1));
  const groups=result&&data&&sameBuild(data,result)?data.groups:[];
  const group=groups.find(g=>g.members.some(m=>m.id===result?.taskId));
  const member=group?.members.find(m=>m.id===result?.taskId);
  const scene=group?.path?'\n场景 · '+group.title+' · '+group.platform+' · '+group.path+
    '\n构建 · '+result?.build+' · 用例 '+(member?.cases.map(c=>c.id).join('、').slice(0,300)||result?.taskId):'';
  const visible=groups.map(g=>({...g,members:g.members.filter(m=>
    [g.title,m.title,m.id,g.path].join(' ').toLowerCase().includes(query.trim().toLowerCase()))})).filter(g=>g.members.length);
  const candidates=visible.find(g=>g.id===group?.id)?.members.filter(m=>group&&!exclusion(group,m))||[];
  const chosen=candidates.filter(m=>selection.includes(m.id));
  const picking=chosen.length>0;
  const clear=()=>{select([]);setChecked(false)};
  const transfer=action==='batch'||action==='confirm'||action==='return'||action==='resume';
  const canExit=!transfer;
  const repairCount=result?.repair?.count??0;
  const archiveCount=result?.archive?1:0;
  const dismiss=()=>{
    if(!canExit)return;
    window.dispatchEvent(new CustomEvent('devbaton:acceptance-state',{detail:{
      projectId,runId,taskId:result?.taskId||choice?.id,status,repairCount,archiveCount
    }}));
    close();
  };

  function display(row:Result){setResult(row);syncMember(row)}
  function syncMember(row:Result){
    if(row.taskId&&row.version!=null)setData(value=>value&&sameBuild(value,row)?{...value,
      groups:value.groups.map(g=>({...g,members:g.members.map(m=>m.id===row.taskId?
        {...m,version:row.version!,status:row.status}:m)}))}:undefined);
  }
  const request=async(kind:Action,selected?:string|null)=>{
    if(inFlight.current)return;
    const read=kind==='open'||kind==='archive';
    if(!read&&!ready)return;
    if(!runId){setError('当前没有可验收的运行，请先选择一项交付。');return}
    let target=selected===null?undefined:selected||result?.taskId||choice?.id;
    const nonce=++active.current;
    inFlight.current=true;
    setAction(kind);
    setError('');
    // Move only within the exact verified build. A failed read keeps the prior
    // decision visible and retryable, with no replay of confirm/return.
    const advance=async(current:Result,id:string)=>{
      const row=await studioCall<Result>(projectId,'accept.open',{runId,taskId:id});
      if(nonce!==active.current)return;
      if(!row.verified||row.runId!==runId||row.taskId!==id||row.receipt!==current.receipt||
        row.build!==current.build||row.presentation!==current.presentation||row.desktopPlatform!==current.desktopPlatform||
        !['待体验','已体验'].includes(row.status)){
        throw Error('下一项或构建已变化，请返回任务列表重新核对。');
      }
      onTask?.(id);
      setChoice({id,title:row.summary?.title});
      setLastArchived(current.archive?current.taskId:undefined);
      write(false);edit('');inspect(false);
      guard(row.trial===true);
      clear();filter('');display(row);
      area.current?.focus({preventScroll:true});
    };
    try{
      if(kind==='batch'){
        if(!group||!result||!picking||chosen.length!==selection.length)return;
        const updated=await studioCall<Grouped>(projectId,'accept.batch',{
          runId,receipt:result.receipt,groupId:group.id,operation:checked?'confirm':'trial',
          members:chosen.map(({id,version})=>({id,version}))
        });
        if(nonce!==active.current)return;
        const fresh=updated.groups?.find(g=>g.id===group.id);
        if(!sameBuild(updated,result)||!fresh||chosen.some(item=>!fresh.members.some(m=>
          m.id===item.id&&m.version>item.version&&m.status===(checked?'已归档':'已体验'))))
          throw Error('批量回执已变化，请重新核对构建。');
        setData(updated);
        const revised=fresh.members.find(m=>m.id===result.taskId);
        if(!checked){
          setChecked(true);guard(true);
          if(revised&&selection.includes(revised.id))setResult({...result,version:revised.version,trial:true,status:revised.status});
          return;
        }
        clear();filter('');
        // Confirmations have committed. A failed follow-up read must never replay them.
        const members=updated.groups.flatMap(g=>g.members);
        const next=members.find(outstanding);
        setLastArchived(chosen.length+' 项');
        try{
          if(next){await advance(result,next.id);if(nonce===active.current)setLastArchived(chosen.length+' 项')}
          else{
            const final=await studioCall<Result>(projectId,'accept.open',{runId,taskId:chosen[0].id});
            if(nonce!==active.current)return;
            if(!sameBuild(updated,final)||final.taskId!==chosen[0].id||!final.archive)throw Error();
            onTask?.(final.taskId);display(final);inspect(true);
          }
        }catch{
          if(nonce!==active.current)return;
          if(revised&&selection.includes(revised.id))setResult({...result,status:'已归档',version:revised.version,
            progress:{total:members.length,remaining:members.filter(outstanding).length,nextTaskId:next?.id,experienced:true}});
          setError('所选任务已归档。请重新读取进度。');
        }
        return;
      }
      if(kind==='next'){
        if(result&&nextTask)await advance(result,nextTask);
        return;
      }
      if(kind==='resume'){
        if(!result?.repair?.canResume||!result.decisionId||!target)return;
        const repair=await studioCall<Result['repair']>(projectId,'repair.resume',{
          runId,taskId:target,decisionId:result.decisionId
        });
        if(nonce===active.current)setResult({...result,repair});
        return;
      }
      let next=await studioCall<Result>(projectId,'accept.'+kind,{
        runId,taskId:target,...(kind!=='open'?{receipt:result?.receipt||receipt,version:result?.version}:{}),
        ...(kind==='return'?{note:note.trim()+scene}:{})
      });
      if(nonce!==active.current)return;
      if(next.error)throw Error(next.error);
      if(kind==='open'&&selected===undefined&&taskId&&next.verified&&(next.progress?.total||0)>1){
        const directory=await studioCall<Grouped>(projectId,'accept.groups',{runId}).catch(()=>undefined);
        if(nonce!==active.current)return;
        if(directory?.groups?.some(g=>!!g.path)&&sameBuild(directory,next))setData(directory);
      }
      if(kind==='open'&&next.tasks?.length&&selected!==null){
        const directory=await studioCall<Grouped>(projectId,'accept.groups',{runId}).catch(()=>undefined);
        if(nonce!==active.current)return;
        if(directory?.verified&&directory.groups?.length&&directory.build===next.build){
          const pending=directory.groups.flatMap(g=>g.members).filter(outstanding);
          let resume='';
          try{resume=sessionStorage.getItem('accept.'+directory.receipt)||''}catch{}
          target=(pending.find(m=>m.id===resume)||pending.find(m=>m.id===next.suggestedTask)||pending[0])?.id;
          if(target){
            const detail=await studioCall<Result>(projectId,'accept.open',{runId,taskId:target});
            if(nonce!==active.current)return;
            if(!sameBuild(directory,detail)||detail.taskId!==target||detail.runId!==runId)throw Error('版本冲突');
            next=detail;setData(directory);markList(true);
          }
        }
      }
      if(kind==='archive'&&next.archive&&(result?.receipt||receipt)&&next.receipt!==(result?.receipt||receipt))throw Error('版本冲突');
      if((next.runId&&next.runId!==runId)||(target&&next.taskId&&target!==next.taskId)||
        (!read&&next.verified&&(next.receipt!==result?.receipt||String(next.build)!==String(result?.build)))||
        (next.archive&&next.build&&String(next.archive.build)!==String(next.build)))throw Error('版本冲突');
      if(kind==='open'&&next.status==='已打回'&&next.taskId&&next.decisionId){
        next.repair=await studioCall<Result['repair']>(projectId,'repair.get',{
          runId,taskId:next.taskId,decisionId:next.decisionId
        });
        if(nonce!==active.current)return;
      }
      // A confirmed trial may refresh the service version without changing the
      // deployment. Keep the same iframe and its component state in that case.
      const sameTask=next.taskId===result?.taskId&&next.receipt===result?.receipt;
      const updated=next.verified&&sameTask&&kind!=='open'?{...next,url:result?.url,
        summary:result?.summary,presentation:result?.presentation,desktopPlatform:result?.desktopPlatform,
        trialHint:result?.trialHint,progress:next.progress||(kind==='archive'?result?.progress:undefined)}:next;
      if(read){
        clear();setLastArchived(undefined);
        if(next.receipt!==result?.receipt)setOpened(false);
        if(next.taskId&&next.verified){setChoice({id:next.taskId,title:next.summary?.title});onTask?.(next.taskId)}
      }
      const following=pendingTask(updated);
      if(kind==='confirm'&&sameTask&&updated.verified&&updated.archive&&following){
        try{
          syncMember(updated);
          await advance(updated,following);
          return;
        }catch{
          if(nonce!==active.current)return;
          setError('本项已归档。暂时无法进入下一项，请重试或返回任务列表。');
        }
      }
      display(updated);
      if(kind!=='trial'){
        write(false);edit('');
        inspect(!!next.archive||kind==='archive');
      }
    }catch(err){
      if(nonce!==active.current)return;
      const message=err instanceof Error?err.message:'暂时无法读取验收环境';
      if(read&&!group)setResult(undefined);
      setError(message);
      if(/决定冲突|版本冲突/.test(message))write(false);
    }finally{
      if(nonce===active.current){setAction(undefined);inFlight.current=false}
    }
  };
  const showTasks=()=>{
    if(inFlight.current||writing)return;
    onTask?.();setChoice(undefined);
    void request(archive?'archive':'open',null);
  };
  useLayoutEffect(()=>{
    const host=area.current!;
    const previous=document.activeElement as HTMLElement|null;
    // Direct links can open this portal before the async board is mounted.
    const restore=new Map<HTMLElement,boolean>();
    const isolate=()=>{
      for(const node of Array.from(document.body.children)){
        if(!(node instanceof HTMLElement)||node===host||restore.has(node))continue;
        restore.set(node,node.inert);
        node.inert=true;
      }
    };
    const observer=new MutationObserver(isolate);
    observer.observe(document.body,{childList:true});
    isolate();
    const navigation=document.querySelectorAll<HTMLElement>('nav,header,[role=navigation],#top,.fb-head');
    setNavHeight(Array.from(navigation).reduce((height,node)=>height+node.offsetHeight,0));
    host.focus({preventScroll:true});
    return ()=>{
      observer.disconnect();
      restore.forEach((value,node)=>node.inert=value);
      previous?.focus({preventScroll:true});
    };
  },[immersive]);
  useEffect(()=>{
    void request(archive?'archive':'open');
    return ()=>{active.current++;inFlight.current=false};
  },[]);
  useEffect(()=>{
    if(result?.repair?.status!=='恢复中'||!result.decisionId||!result.taskId)return;
    let stopped=false,timer:number;
    async function poll(){
      try{
        const repair=await studioCall<Result['repair']>(projectId,'repair.get',{
          runId,taskId:result?.taskId,decisionId:result?.decisionId
        });
        if(stopped)return;
        setResult(current=>current?.decisionId===result?.decisionId&&current?{...current,repair}:current);
        if(repair?.status!=='恢复中')return;
      }catch{if(stopped)return}
      timer=window.setTimeout(poll,2500);
    }
    timer=window.setTimeout(poll,1500);
    return ()=>{stopped=true;window.clearTimeout(timer)};
  },[projectId,runId,result?.taskId,result?.decisionId,result?.repair?.status]);
  useEffect(()=>{
    if(!guarded)return;
    // A second click of the previous confirmation must not sign another task
    // which happened to have its own trial already recorded.
    const timer=window.setTimeout(()=>guard(false),550);
    return ()=>window.clearTimeout(timer);
  },[guarded,result?.taskId]);
  useEffect(()=>{
    if(!group||!result?.taskId)return;
    area.current?.querySelector('.ea-member[aria-current=true]')?.scrollIntoView({block:'nearest'});
    if(eligible)try{sessionStorage.setItem('accept.'+result.receipt,result.taskId)}catch{}
  },[group?.id,result?.taskId,eligible]);
  useEffect(()=>{
    if(picking||external||reuse||!link||!eligible||trial||action||writing)return;
    const receive=(event:MessageEvent)=>{
      if(event.origin!==link.origin||event.source!==frame.current?.contentWindow||
        event.data?.type!=='devbaton:trial'||event.data.receipt!==result?.receipt)return;
      void request('trial');
    };
    window.addEventListener('message',receive);
    return ()=>window.removeEventListener('message',receive);
  },[link?.origin,eligible,trial,action,writing,result,external,reuse,picking]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing||e.defaultPrevented||e.key!=='Escape')return;
      e.preventDefault();
      if(transfer)return;
      if(picking)clear();
      else if(writing)write(false);
      else if(immersive&&evidence&&!decided)inspect(false);
      else if(canList&&!group)showTasks();
      else dismiss();
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });

  const title=result?.summary?.title||choice?.title||result?.taskId||taskId||projectId;
  return createPortal(<div ref={area} className="ea-root" role="dialog" aria-modal="true" aria-label="最终验收" tabIndex={-1} data-appearance={theme} data-immersive={immersive}>
    {!immersive?<Pending projectId={projectId} runId={runId} result={result} status={status} error={error}
      busy={!!action||(!result&&!error)} close={dismiss} refresh={()=>void request(archive?'archive':'open')}
      choose={task=>{markList(true);onTask?.(task.id);setChoice(task);void request(archive?'archive':'open',task.id)}}/>:<>
    <div className="ea-heading">
      {canList&&!group&&<button type="button" className="ea-picker-back" data-testid="accept.tasks" onClick={showTasks} disabled={!!action||writing}><Glyph name="left"/>任务列表</button>}
      <div className="ea-context">
        <div><small>最终验收　/　{projectId}{result?.taskId&&'　/　'+result.taskId}</small><h2 title={title}>{title}</h2></div>
      </div>
      {result?.build&&<div className="ea-build">
        <span>构建 <b data-testid="accept.build">{result.build}</b></span>
        <span>验收第 <b data-testid="trial.count">{result.round??1}</b> 轮</span>
        {result.evidence?.pr&&<span>PR #{result.evidence.pr}</span>}
      </div>}
      <span className="ea-space"/>
      {eligible&&!writing&&<div className="ea-tabs" role="group" aria-label="切换视图">
        <button type="button" data-testid="accept.trial" aria-pressed={!evidence} onClick={()=>inspect(false)}><Glyph name="screen"/>亲自体验</button>
        <button type="button" data-testid="accept.evidence" aria-pressed={evidence} onClick={()=>inspect(true)}><Glyph name="proof"/>验收证据</button>
      </div>}
      <button type="button" className="ea-icon" data-testid="accept.exit" aria-label="退出验收" onClick={dismiss} disabled={!canExit}><Glyph name="exit"/></button>
    </div>
    {result?.previous&&<div className="ea-feedback"><b>上轮反馈</b><span data-testid="accept.previous" title={result.previous}>{result.previous}</span></div>}
    <div className="ea-stage">
    {group&&<aside className="ea-groups" aria-label="按功能验收">
      <label className="ea-search"><Glyph name="search"/><input data-testid="accept.taskFilter" aria-label="搜索功能或任务"
        placeholder="搜索功能或任务" disabled={!!action||writing} value={query} onChange={e=>{filter(e.target.value);clear()}}/></label>
      <div className="ea-directory">
        {visible.map(g=><section key={g.id}>
          <div className="ea-unit"><strong title={g.title}>{g.title}</strong><small>{g.members.filter(m=>m.status==='已归档').length} / {g.members.length}</small></div>
          {g.id===group.id&&g.path&&<small title={g.path}>{g.platform} · {g.path}</small>}
          {g.id===group.id&&g.canBatch&&<button type="button" data-testid="accept.selectEligible" disabled={!!action||writing||!candidates.length}
            onClick={()=>{setChecked(false);select(candidates.map(m=>m.id))}}>选中本组可验项 · {candidates.length}</button>}
          {g.members.map(m=>{
            const blocked=exclusion(g,m);
            const selected=selection.includes(m.id);
            return <div key={m.id} className="ea-member" aria-current={m.id===result?.taskId}>
              <button type="button" role="checkbox" aria-label={'勾选 '+m.title} aria-checked={selected}
                title={blocked||(g.id!==group.id?'先打开该功能':'加入本次验收')} disabled={!!blocked||!!action||writing||g.id!==group.id}
                onClick={()=>{setChecked(false);select(selected?selection.filter(id=>id!==m.id):[...selection,m.id])}}>
                {selected&&<Glyph name="tick"/>}</button>
              <button type="button" title={m.title} disabled={!!action||writing||m.status==='反馈待同步'}
                onClick={()=>void request('open',m.id)}><span>{m.title}</span><small>{m.id} · {blocked||m.status}</small></button>
            </div>;
          })}
        </section>)}
        {!visible.length&&<p>没有匹配的任务</p>}
      </div>
    </aside>}
    <div className="ea-body">
      {decided&&result?.archive?<EvidencePane result={result}/>:result?.status==='已打回'?<div className="ea-message">
        <Glyph name="back"/><h3>已打回原任务</h3>
        <p data-testid="repair.feedback">{result.repair?.feedback}</p>
        {result.repair?.owner&&<small>任务 {result.repair.owner}　·　第 {result.repair.round} 轮</small>}
        <strong data-testid="repair.status" role="status">{action==='resume'?'正在恢复原开发会话':result.repair?.status}</strong>
        {result.repair?.reason&&action!=='resume'&&<p>{result.repair.reason}</p>}
        {result.repair?.canResume&&result.decisionId&&!['已恢复','已合入','恢复中'].includes(result.repair.status||'')&&<>
          <small>使用原开发账号和会话，在独立分支中处理反馈。</small>
          <button type="button" className="ea-primary" data-testid="repair.resume" disabled={!!action} onClick={()=>request('resume')}>
            {result.repair.status==='待准备'?'恢复原开发会话':'重试恢复原会话'}
          </button>
        </>}
      </div>:eligible&&result?<>
        {external?!evidence&&!writing&&<TrialGuide result={result} link={link} trial={trial} opened={opened} launch={()=>setOpened(true)}/>:link?<iframe key={result.receipt} ref={frame} title="验收环境" data-testid="trial.frame" src={link.href}
          onLoad={()=>frame.current?.contentWindow?.postMessage({type:'devbaton:environment',receipt:result.receipt,build:result.build},link.origin)}
          sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" hidden={evidence||writing}/>:
          !evidence&&!writing&&<div className="ea-message"><h3>无法嵌入当前环境</h3><p>请核对部署地址，或在已连接的验收环境中体验后登记。</p></div>}
        {evidence&&!writing&&<EvidencePane result={result}/>}
        {writing&&<div className="ea-form">
          <h3>打回修改</h3>
          <p>反馈将回到原任务。已合入的提交会保留，修复将在下一轮继续。</p>
          {scene&&<p>{scene}</p>}
          <textarea data-testid="return.note" autoFocus rows={6} maxLength={8192-scene.length} value={note} aria-label="返修反馈" placeholder="遇到了什么问题？期望看到什么结果？" disabled={transfer} onChange={e=>edit(e.target.value)}/>
          <div><button type="button" disabled={transfer} onClick={()=>write(false)}>取消</button>
            <button type="button" data-testid="return.submit" className="ea-primary" disabled={!note.trim()||!!action} onClick={()=>request('return')}>提交反馈</button></div>
        </div>}
      </>:<div className="ea-message">
        <Glyph name="proof"/><h3>{status}</h3>
        {!action&&<p>{conflict?'该构建已有更新。请重新读取最新状态。':error||'没有匹配的已验证构建。本次没有提交决定。'}</p>}
      </div>}
    </div>
    </div>
    {picking?<div className="ea-actions" role="group" aria-label="批量验收">
      <strong data-testid="accept.selection" role="status">已选 {chosen.length} 项</strong>
      <small>仅归档所选任务，其他任务保持原状</small>
      {error&&<span className="ea-error" role="alert">{error}</span>}
      <span className="ea-space"/>
      <button type="button" disabled={!!action} onClick={()=>{clear();setError('')}}>取消选择</button>
      <button type="button" className="ea-primary" data-testid={checked?'accept.batchConfirm':'accept.batchTrial'}
        disabled={!!action||guarded} onClick={event=>{if(event.detail<2)void request('batch')}}>
        {action?'正在核对…':checked?'确认归档 '+chosen.length+' 项':'核对同组体验'}</button>
    </div>:<div className="ea-actions" key={'actions-'+result?.taskId}>
      <span className="ea-status" role="status" data-ready={trial||!!result?.archive}>
        <i/><span data-testid="accept.status">{eligible?<span data-testid="trial.state">{status}</span>:status}</span>
      </span>
      {progress&&progress.total>1&&<span className="ea-completed" data-testid="accept.completed" role="status">
        <i style={{'--pct':(100*(progress.total-progress.remaining)/progress.total)+'%'} as React.CSSProperties}/>
        已处理 {progress.total-progress.remaining} / {progress.total}
      </span>}
      {lastArchived&&eligible&&!writing&&!error&&<span className="ea-last" role="status">{lastArchived} 已归档</span>}
      <span className="ea-sr" data-testid="layout.navigationHeight">{navHeight}</span>
      <span className="ea-sr">返修 <span data-testid="repair.count">{repairCount}</span> · 归档 <span data-testid="archive.count">{archiveCount}</span></span>
      {error&&(eligible||decided)&&<span className="ea-error" role="alert">{error}</span>}
      {!external&&link&&eligible&&!writing&&<a href={link.href} target="_blank" rel="noopener noreferrer" title="在新窗口体验" aria-label="在新窗口体验"><Glyph name="open"/></a>}
      <span className="ea-space"/>
      {decided?<>{result?.archive&&<button type="button" disabled={!!action} data-testid="archive.open" onClick={()=>request('archive')}><Glyph name="proof"/>读取归档</button>}
        {nextTask?<button type="button" className="ea-primary" disabled={!!action} data-testid="accept.next" onClick={()=>request('next')}>下一项 {nextTask}<Glyph name="next"/></button>:
          <button type="button" className="ea-primary" disabled={!canExit} onClick={dismiss}>返回看板</button>}</>:
        !writing&&!result?.tasks&&<>
          {!eligible&&<button type="button" disabled={!!action} onClick={()=>request(archive?'archive':'open')}><Glyph name="retry"/>重新读取</button>}
          {eligible&&<button type="button" data-testid="accept.return" disabled={!!action} onClick={()=>{setError('');write(true)}}><Glyph name="back"/>打回修改</button>}
          {eligible&&!trial&&<button type="button" data-testid="trial.record" className={reuse||(external&&opened)?'ea-primary':''} disabled={!!action} onClick={()=>request('trial')}>
            {action==='trial'?'核对中…':reuse?'核对已有体验':external?'核对体验记录':'我已体验'}</button>}
          <button type="button" className="ea-primary" data-testid="accept.confirm" disabled={!trial||!!action||guarded} onClick={e=>{if(e.detail<2)void request('confirm')}}><Glyph name="tick"/>确认归档</button>
        </>}
    </div>}
    </>}
  </div>,document.body);
}
export default EnvironmentAcceptance;
