import {Activity,useAgentStream} from './AgentActivity';
import {SourceDetails,type SourceCard} from './DeliveryContext';
import React,{useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import type {Project,WorkbenchViewDeps} from '../types';
import {DetailModal,PageLoading} from './DetailModal';
import {useRoleModels} from '../lib/roleModels';
import {bi} from '../lib/i18n';

type Props={project:Project;deps:WorkbenchViewDeps;settings:()=>void};
type Card={source?:SourceCard;runId:string;plan:string;id:string;title:string;agent?:string;units:string[];
  lane:string;base:string;ready:boolean;state:string;reason:string;revision:string};
type Board={cards:Card[];preview?:boolean};
type Proposal=Pick<Card,'runId'|'id'|'title'|'plan'|'agent'|'units'|'revision'>&{permission:string};
type Answer={suggestion?:Proposal;tools?:import('../types').PlannerTool[];promptBytes?:number;contextMode?:string;usage?:{calls:number;total:number;unknown:number};answer:string;provider:string;model?:string;tokens?:{input:number;output:number;cacheRead?:number}};
const identity=(c:Card)=>c.runId+'/'+c.id;
const lane=(card:Card)=>card.lane==='ready'?0:card.lane==='waiting'?1:2;

function BoardView({project,deps,close}:Props & {close:()=>void}) {
  const [data,setData]=useState<Board>();
  const [busy,setBusy]=useState('');
  const [message,setMessage]=useState('');
  const [started,setStarted]=useState<Card>();
  const [released,setReleased]=useState<string[]>([]);
  const [version,refresh]=useState(0);
  useEffect(()=>{
    let current=true;
    deps.wf.invoke(project.id,'task_board',{action:'list'}).then(result=>{
      if(current)setData(result);
    }).catch(error=>{if(current)setMessage(error.message)});
    return ()=>{current=false};
  },[project.id,deps,version]);
  useEffect(()=>{
    if(!data || busy || data.preview || !data.cards.some(card=>card.lane==='active' && card.state!=='PASS'))return;
    // Poll the small board summary only while a task is in flight and visible.
    let timer:number;
    function schedule(){
      window.clearTimeout(timer);
      if(!document.hidden)timer=window.setTimeout(()=>refresh(v=>v+1),5000);
    }
    schedule();
    document.addEventListener('visibilitychange',schedule);
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',schedule)};
  },[data,busy]);
  async function start(card:Card){
    if(!card.ready||busy)return;
    setBusy(identity(card));setMessage('');
    try{
      const result=await deps.wf.invoke(project.id,'task_board',{action:'start',unitId:card.id,runId:card.runId,revision:card.revision});
      if(!result.queued)throw Error('尚未进入执行队列，请刷新看板');
      if(result.preview)setReleased(prev=>prev.concat(result.units.map((id:string)=>card.runId+'/'+id)));
      else {setStarted(card);setMessage('已加入执行队列 · '+card.title)}
      refresh(v=>v+1);
    }catch(e){setMessage((e as Error).message);refresh(v=>v+1)}
    finally{setBusy('')}
  }
  function plan(card?:Card){
    if(card)deps.store.state.planSelection={kind:'run',id:card.runId};
    close();deps.go('plan',project.id);
  }
  return <DetailModal open onClose={close} title={bi('任务看板','Task board')}
    subtitle={project.label+' · '+(data?.preview?'演示队列，不会启动真实 Agent':'开发阶段 · 已批准的任务')}
    footer={<><button type="button" className="subtle" disabled={!!busy} onClick={()=>{setReleased([]);setMessage('');refresh(v=>v+1)}}>刷新看板</button>
      <button type="button" onClick={()=>plan()}>任务编排 →</button></>}>
    {started&&data&&!data.cards.some(c=>c.runId===started.runId)?
      <section className="db-guide"><strong>{started.title}</strong>
        <p>已离开开发队列，请查看这次运行的检查和评审结果。</p>
        <button type="button" onClick={()=>plan(started)}>查看本次进度</button></section>:
      message&&<p role="status">{message}</p>}
    {!data&&!message&&<PageLoading/>}
    {data&&!data.cards.length&&!started&&<section className="db-guide"><strong>暂无开发中的任务</strong>
      <p>在任务编排中批准草案，将需要逐项启动的任务选为手动执行。自动任务会按依赖直接排队。</p>
      <button type="button" onClick={()=>{close();deps.go('brief',project.id)}}>发起需求讨论</button></section>}
    {!!data?.cards.length&&<>
      <p className="wb-sub">开始后由执行器按并发上限派发，可能产生模型用量。串行组按依赖顺序执行。</p>
      <div className="db-task-lanes">{['可以开始','等待条件','已派发与完成'].map((name,i)=>{
        const cards=data.cards.filter(c=>(released.includes(identity(c))?2:lane(c))===i);
        return <section key={name}><h4>{name} · {cards.length}</h4>
          {cards.map(card=>{
            const key=identity(card),sent=released.includes(key);
            const statusId='board-status-'+card.revision;
            return <article key={key}>
              <small>{card.plan}{card.base&&' · '+card.base}</small>
              <strong>{card.title}</strong>
              {card.source&&<SourceDetails source={card.source} title="源码"/>}
              <small>{card.agent||'项目执行器'}{card.units.length>1?' · 同组 '+card.units.join('、'):''}</small>
              <span role="status" id={statusId} data-public-description="true" data-testid={'board.result.'+card.id}>{sent?'已派发':card.reason||'已就绪'}</span>
              <div className="db-guide-actions">
                {i!==2&&<button type="button" className="primary" aria-describedby={statusId} data-testid={'board.start.'+card.id}
                  disabled={!!busy||!card.ready||sent} onClick={()=>start(card)}>
                  {busy===key?'派发中…':card.units.length>1?'开始整组 · '+card.units.length:'开始'}</button>}
                {!data.preview&&<button type="button" className="subtle" onClick={()=>plan(card)}>查看进度</button>}
              </div>
            </article>})}
        </section>
      })}</div>
    </>}
  </DetailModal>
}

type Access={note:string;dispatch:boolean;version:string};
function ProjectAccess({project,deps,busy}:Pick<Props,'project'|'deps'>&{busy:boolean}){
  const [saved,setSaved]=useState<Access>();
  const [draft,setDraft]=useState<Access>();
  const [message,status]=useState('');
  const [pending,lock]=useState(false);
  async function sync(value?:Access){
    lock(true);status('');
    try{
      const result=await deps.wf.invoke(project.id,'project_memory',value||{});
      setSaved(result);setDraft(result);status(value?'已保存，下次提问生效':'');
    }catch(e){status((e as Error).message)}
    finally{lock(false)}
  }
  return <details className="db-access" onToggle={e=>{if(e.currentTarget.open&&!draft&&!pending)void sync()}}>
    <summary data-testid="assistant.access">项目记忆与派发权限</summary>
    <small>可用 /ref 名称 问题 引用本机已授权给当前 Pi 模型的 Skill 或只读 MCP。引用时禁止派发。</small>
    <small>仅保存本项目约定，Pi 需要时可读取并发送给所选服务。请勿填写密码或密钥。</small>
    {draft&&<fieldset disabled={pending||busy}>
      <textarea aria-label="项目约定" data-testid="assistant.note" maxLength={1200} rows={3}
        placeholder="例如，修改告警配置时必须验证重启后仍然生效。" value={draft.note}
        onChange={e=>{setDraft({...draft,note:e.target.value});status('')}}/>
      <label><input type="checkbox" data-testid="assistant.permission" checked={draft.dispatch}
        onChange={e=>{setDraft({...draft,dispatch:e.target.checked});status('')}}/>允许 Pi 建议派发已批准的任务，启动前由我确认</label>
      <div className="db-guide-actions">
        <button type="button" onClick={()=>{setDraft({...draft,note:''});status('保存后清空')}} disabled={!draft.note}>清空内容</button>
        <button type="button" data-testid="assistant.remember" disabled={draft.note===saved?.note&&draft.dispatch===saved?.dispatch}
          onClick={()=>void sync(draft)}>保存约定与权限</button>
      </div>
    </fieldset>}
    <small role="status">{pending?'同步中…':message}</small>
    {!pending&&(!draft||message.includes('已变更'))&&<button type="button" onClick={()=>void sync()}>重新加载</button>}
  </details>
}

function Dispatch({project,deps,card,busy}:Pick<Props,'project'|'deps'>&{card:Proposal;busy:boolean}){
  const [state,setState]=useState('');
  async function confirm(){
    setState('正在排队…');
    try{
      const {runId,id:unitId,revision,permission}=card;
      await deps.wf.invoke(project.id,'task_board',{action:'confirm',runId,unitId,revision,permission});
      setState('已加入执行队列，请在任务看板查看进度');
    }catch(e){setState((e as Error).message)}
  }
  return <section className="db-proposal">
    <small>{card.plan} · {card.agent||'项目执行器'}</small>
    <b>{card.title}</b>
    {card.units.length>1&&<small>整组启动 · {card.units.join('、')}</small>}
    {state?<span role="status">{state}</span>:<button type="button" data-testid="assistant.confirm" disabled={busy}
      onClick={confirm}>确认启动{card.units.length>1?'整组任务':'任务'}</button>}
  </section>
}

function Assistant({project,deps,settings,close,board}:Props & {close:()=>void;board:()=>void}) {
  const [topic,setTopic]=useState('start');
  const [question,setQuestion]=useState('');
  const [expandHelp,showHelp]=useState(false);
  const [history,setHistory]=useState<{question:string;result:Answer}[]>([]);
  const [answer,setAnswer]=useState<Answer>();
  const log=React.useRef<HTMLDivElement>(null);
  const follow=React.useRef(true);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [streamId,setStreamId]=useState('');
  const stream=useAgentStream(project.id,streamId,1,()=>{});
  async function stop(){
    try{await deps.wf.invoke(project.id,'stop_assistant',{streamId})}
    catch(e){setError(String(e))}
  }
  const model=useRoleModels(project.id,deps)('planner');
  const direct=model.startsWith('内置 Pi');
  useEffect(()=>{
    const el=log.current;
    if(follow.current&&el)el.scrollTop=el.scrollHeight;
  },[stream.feed,busy,history]);
  useEffect(()=>{setHistory([]);setAnswer(undefined)},[model]);
  const local=project.profile==='inbox';
  const topics=[
    {id:'start',name:'如何开始',text:local?'先保存任务和设计稿。接入本地仓库时核对迁移预览，确认后复制资料并保留原件。':'在需求讨论中选择资料，确认范围并采纳草案。到任务编排校验、批准，再从看板启动已就绪的手动任务。'},
    {id:'setup',name:'接入与配置',text:local?'从目录绑定接入本机 Git 仓库，核对迁移数量和目标项目。': '当前项目已接入执行器。本地开发和验收无需 GitHub 授权。要提交 PR，在发布配置中核对远端和目标分支，预检权限。主 Agent 在项目设置的「Agent 与模型」中选择。'},
    {id:'tests',name:'测试与复跑',text:'在测试中心选择已保存的自动化用例，核对当前版本和环境后复跑。固定脚本直接操作应用，不调用模型。独立 QA 和评审另计用量。失败时先检查步骤截图、定位和实际断言。'}
  ];
  const costHelp={name:'模型用量',text:'更多 → 项目用量可查每日消耗。任务编排可点开开发、测试或评审节点。输入包含 CLI 上下文和缓存读取，输出包含模型回复。固定用例复跑无需模型。'};
  const releaseHelp={name:'提交与合入',text:'推送分支只会上传代码。要合入，请到发布配置选择正式 PR，核对目标分支并开启自动合入。仅本地验收不会创建 PR。'};
  const suggested=/合入|合并|推送|提审|发布|\bpr\b/i.test(question)?releaseHelp:
    /token|消耗|费用|用量/i.test(question)?costHelp:
    /复跑|自动化|用例|测试|脚本|retest|rerun/i.test(question)?topics[2]:
    /接入|配置|授权|绑定|github|gitlab|模型|设置/i.test(question)?topics[1]:
    /看板|开始|规划|任务|拆分|需求|派发/.test(question)?topics[0]:undefined;
  const selected=topics.find(t=>t.id===topic)!;
  async function ask(){
    if(busy||!question.trim())return;
    setError('');setBusy(true);setAnswer(undefined);
    const streamId='ask-'+crypto.randomUUID();
    setStreamId(streamId);
    follow.current=true;showHelp(false);
    try{
      const result=await deps.wf.invoke(project.id,'assistant_query',{question:question.trim(),confirmed:true,streamId,
        history:history.slice(-3).flatMap(h=>[h.question.slice(0,800),h.result.answer.slice(0,2000)])},70000);
      setHistory(rows=>[...rows.slice(-11),{question:question.trim(),result}]);
      setAnswer(result);setQuestion('');
    }
    catch(e){setError((e as Error).message)}
    finally{setBusy(false);setStreamId('')}
  }
  return <DetailModal open onClose={close} title={bi('项目助手','Project assistant')} subtitle={project.label}>
    <div className="db-guide-actions">{topics.map(t=><button type="button" key={t.id} aria-pressed={topic===t.id}
      data-testid={'assistant.'+t.id} onClick={()=>{setTopic(t.id);showHelp(t.id!==topic||!expandHelp)}}>{t.name}</button>)}</div>
    {(!history.length&&!busy||expandHelp)&&<section className="db-guide">
      <small aria-describedby="db-help-body" data-testid="assistant.cost">本地规则 · 不调用模型</small>
      <strong aria-describedby="db-help-body" data-testid="assistant.heading">{selected.name}</strong>
      <p id="db-help-body" data-public-description="true">{selected.text}</p>
      <div className="db-guide-actions">
        {topic==='setup'&&deps.openBindings&&<button type="button" onClick={()=>{close();deps.openBindings?.()}}>目录绑定</button>}
        {!local&&topic==='setup'&&<button type="button" onClick={()=>{close();settings()}}>项目设置</button>}
        {!local&&topic==='tests'&&<button type="button" onClick={()=>{close();deps.go('tests',project.id)}}>打开测试中心</button>}
        {topic==='start'&&<button type="button" onClick={()=>{close();deps.go('brief',project.id)}}>新需求讨论</button>}
        {!local&&topic==='start'&&<button type="button" onClick={board}>查看任务看板</button>}
      </div>
    </section>}
    {!local&&!project.preview&&<section className="db-ask">
      <div className="db-assistant-head">
        <label htmlFor="lead-question">主 Agent · {model||'项目规划模型'}</label>
        {history.length>0&&<button type="button" className="subtle" disabled={busy} onClick={()=>{setHistory([]);setAnswer(undefined)}}>新话题</button>}
        {deps.openModels&&<button type="button" className="subtle" disabled={busy} onClick={()=>{close();deps.openModels?.()}}>模型设置</button>}
      </div>
      {!history.length&&!busy&&<small>{direct?'Pi 可按需查询本项目任务，不会代你启动或验收。':'已沿用项目执行器，无需另配 Pi。'}</small>}
      {direct&&<ProjectAccess project={project} deps={deps} busy={busy}/>}
      {(!!history.length||busy)&&<div ref={log} className="db-assistant-log" role="log"
        onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.clientHeight-el.scrollTop<44}}>
        {history.map(({question:q,result:r},i)=><React.Fragment key={i}>
          <article className="db-turn user">{q}</article>
          <article className="db-turn" data-testid="assistant.answer">
            <small>{r.provider==='pi'?'内置 Pi':r.provider} · {r.model||'默认模型'}</small>
            <Activity tools={r.tools}/><div>{r.answer}</div>
            {direct&&r.suggestion&&i===history.length-1&&<Dispatch key={r.suggestion.permission}
              card={r.suggestion} project={project} deps={deps} busy={busy}/>}
            <details className="db-assistant-usage"><summary>{r.tokens?(r.tokens.input+r.tokens.output).toLocaleString()+' Token':'用量未上报'}</summary>
              {r.tokens&&<small>输入 {r.tokens.input.toLocaleString()}（含缓存读取 {(r.tokens.cacheRead??0).toLocaleString()}） · 输出 {r.tokens.output.toLocaleString()}
                {r.promptBytes!=null&&' · 工作台发送 '+r.promptBytes.toLocaleString()+' 字节'}</small>}
              {r.usage&&<small>本项目助手累计 {r.usage.calls} 次 · 已上报 {(r.usage.total??0).toLocaleString()} Token · 未上报 {r.usage.unknown} 次</small>}
            </details>
          </article>
        </React.Fragment>)}
        {busy&&<><article className="db-turn user">{question}</article><article className="db-turn">
          <small role="status"><span className="db-live-dot"/> {stream.live?'正在回答':'正在同步回答'}</small>
          <Activity active tools={stream.feed.tools}/><div>{stream.feed.text}</div>
        </article></>}
      </div>}
      {error&&<p role="alert">{error}</p>}
      {suggested&&!busy&&!answer&&<div className="db-guide" data-testid="assistant.suggestion">
        <small>本地参考 · {suggested.name} · 0 Token</small><p>{suggested.text}</p>
      </div>}
      <div className="db-composer">
        <textarea id="lead-question" data-testid="assistant.question" rows={2} maxLength={800} disabled={busy}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&(e.metaKey||e.ctrlKey)){e.preventDefault();void ask()}}}
          placeholder={history.length?'继续提问…':'例如，如何复跑之前的测试用例？'} value={question}
          onChange={e=>{setQuestion(e.target.value);setAnswer(undefined);setError('')}}/>
        <div className="db-guide-actions"><small>{history.length?'携带最近 3 轮 · 关闭后清空':'⌘ / Ctrl + Enter 发送'}</small>
          {busy?<button type="button" data-testid="assistant.stop" onClick={stop}>停止回答</button>:
            <button type="button" data-testid="assistant.ask" className="primary" disabled={!question.trim()} onClick={ask}>
              {suggested?'继续询问主 Agent':'发送给主 Agent'}</button>}</div>
      </div>
    </section>}
  </DetailModal>
}

export function WorkbenchActions(props:Props){
  const [panel,setPanel]=useState('');
  const close=()=>setPanel('');
  const board=()=>setPanel('board');
  return <>
    <button type="button" className="subtle" data-testid="assistant.open" onClick={()=>setPanel('assistant')}>{bi('项目助手','Assistant')}</button>
    {props.project.profile!=='inbox'&&<button type="button" data-testid="board.open" onClick={board}>{bi('任务看板','Task board')}</button>}
    {panel&&createPortal(panel==='board'?<BoardView key={props.project.id} {...props} close={close}/>:<Assistant key={props.project.id} {...props} board={board} close={close}/>,document.body)}
  </>;
}
