import {StudioSelect,StudioSwitch} from './StudioControls';
import {describe} from '../lib/description';
import {useRoleModels} from '../lib/roleModels';
import React,{useEffect,useState} from 'react';
import {DetailModal,PageLoading} from './DetailModal';
import type {Project,ProjectInfo,WorkbenchViewDeps} from '../types';
import {bi} from '../lib/i18n';

type Settings={ changes?:unknown;
  yaml:string; rules:string; revision:string; restartRequired:boolean; changed:boolean;
  effective:{
    preset:string;usage?:{compactEdits?:boolean};
    workflow:{execution:string; concurrency:number; componentFirst:boolean;developer?:string; reviewer?:string};
    testing:{visual:{enabled:boolean};functional:{enabled:boolean};evidence:{screenshots:string}};
    review:{enabled:boolean};repair:{enabled:boolean}
  };
};
type Props={project:Project;deps:WorkbenchViewDeps;onClose:()=>void};
export function ProjectSettings({project,deps,onClose}:Props){
  const [data,setData]=useState<Settings>();
  const [info,setInfo]=useState<ProjectInfo>();
  const modelLabel=useRoleModels(project.id,deps,info);
  const [text,setText]=useState('');
  const [rules,setRules]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [saved,setSaved]=useState(false);
  const [revision,setRevision]=useState('');
  const request=(input:Record<string,unknown>)=>deps.wf.invoke(project.id,'workflow_settings',input) as Promise<Settings>;
  function present(s:Settings){setData(s);setText(s.yaml);setRules(s.rules);}
  useEffect(()=>{
    let live=true;
    request({}).then(s=>{if(live){present(s);setRevision(s.revision);}}).catch(e=>{if(live)setMessage(String(e));});
    deps.wf.invoke(project.id,'project_info',{}).then((s:ProjectInfo)=>{if(live)setInfo(s);}).catch(()=>{});
    return ()=>{live=false;};
  },[project.id]);
  async function preview(patch?:object,yaml=text,apply=false){
    if(busy)return;
    setBusy(true);setMessage('');
    try{
      const s=await request({yaml,rules,revision,patch,apply});
      if(s.revision!==revision)throw Error('磁盘中的配置已更新。请关闭后重新打开。');
      present(s);
      if(apply)setSaved(true);
      setMessage(apply?'已写入项目文件。重启项目执行器后生效，已有计划需要重新校验。':s.changed?'已校验 · 尚未保存':'配置有效');
    }catch(e){setMessage(String(e));}finally{setBusy(false);}
  }
  function download(){
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([text||'version: 3\npreset: standard\n'],{type:'application/yaml'}));
    link.download='config.yaml';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  }
  const v=data?.effective;
  return <DetailModal open onClose={()=>{if(!busy)onClose();}} title={bi('项目工作流','Project workflow')} subtitle={project.label+' · .devbaton/config.yaml'}
    footer={<><span role="status" className="wb-sub">{message}</span>
      <button type="button" disabled={busy} onClick={onClose}>{saved?'完成':'取消'}</button>
      {!saved&&<button type="button" className="primary" disabled={busy||!data} onClick={()=>preview(undefined,text,true)}>保存更改</button>}</>}>
    {!v?(message?<p>{message}</p>:<PageLoading/>):<fieldset className="db-settings" disabled={busy||saved}>
      {info&&<div className="db-setting-link">
        <span>{bi('交付方式','Delivery')} · {info.profile==='delivery'?
          [info.git?.provider||'Git',info.git?.target].filter(Boolean).join(' · '):bi('仅本地','Local only')}</span>
        <a href={'/?'+new URLSearchParams({view:'project-setup',settings:'delivery',projectId:project.id})}>{bi('检查配置','Check setup')}</a>
      </div>}
      {deps.openModels&&<div className="db-setting-link"><span>{bi('主 Agent 用于助手问答和需求规划。已启动任务保留原模型。','The lead agent handles questions and planning. Existing runs keep their models.')}</span>
        <button type="button" onClick={()=>deps.openModels?.()}>{bi('Agent 与模型','Agents & models')}</button></div>}
      <div className="db-setting-pair">
        <div className="studio-field">工作流预设<StudioSelect label="工作流预设" testId="workflow.preset" value={v.preset}
          onChange={preset=>preview({preset})} items={[{value:'light',label:'轻量开发'},{value:'standard',label:'标准交付'},{value:'fidelity',label:'高保真 UI'},{value:'device',label:'设备交付'}]}/></div>
        <div className="studio-field">执行方式<StudioSelect label="执行方式" value={v.workflow.execution}
          onChange={execution=>preview({workflow:{execution}})} items={[{value:'hybrid',label:'桌面讨论 + 独立任务执行'},{value:'cli',label:'独立 CLI'},{value:'desktop',label:'桌面单任务'}]}/></div>
        <div className="studio-field">最大并发<StudioSelect label="最大并发" value={String(v.workflow.concurrency)}
          onChange={value=>preview({workflow:{concurrency:Number(value)}})} items={Array.from({length:16},(_,i)=>({value:String(i+1),label:String(i+1)}))}/></div>
        <div className="studio-field">截图策略<StudioSelect label="截图策略" value={v.testing.evidence.screenshots}
          onChange={screenshots=>preview({testing:{evidence:{screenshots}}})} items={[{value:'checkpoints',label:'关键步骤截图'},{value:'all',label:'逐步截图'}]}/></div>
      </div>
      <details>
        <summary>{bi('执行器与模型分工','Agents and model assignments')}</summary>
        <div className="db-setting-pair">
          {(['developer','reviewer'] as const).map(k=>{
            const name=k==='developer'?'开发 Agent':'审核 Agent';
            const active=k==='developer'?info?.defaultAgent:info?.reviewAgent;
            const list=k==='developer'?info?.developmentAgents:info?.reviewAgents;
            return <div key={k} className="studio-field">{name}
              <StudioSelect label={name} value={v.workflow[k]||active||''}
                onChange={value=>preview({workflow:{[k]:value}})}
                items={(list||[]).map(value=>({value,label:[value,value===active&&modelLabel(k==='developer'?'developer':'review')].filter(Boolean).join(' · ')}))}/>
            </div>;
          })}
          {(['planner','developer','qa','review'] as const).map((role,i)=>modelLabel(role) &&
            <small key={role} className="db-model-note">{bi(['主 Agent','开发','测试','评审'][i],role)} · {modelLabel(role)}</small>)}
          </div>
      </details>
      <details>
        <summary>{bi('开发、测试与评审','Development, testing and review')}</summary>
        <div className="db-switches">
          {([
            ['组件优先开发',v.workflow.componentFirst,{workflow:{componentFirst:!v.workflow.componentFirst}}],
            ['UI 视觉检查',v.testing.visual.enabled,{testing:{visual:{enabled:!v.testing.visual.enabled}}}],
            ['功能自动测试',v.testing.functional.enabled,{testing:{functional:{enabled:!v.testing.functional.enabled}}}],
            ['独立代码审核',v.review.enabled,{review:{enabled:!v.review.enabled}}],
            ['Codex 单文件精简开发',!!v.usage?.compactEdits,{usage:{compactEdits:!v.usage?.compactEdits}}],
            ['自动返修',v.repair.enabled,{repair:{enabled:!v.repair.enabled}}]
          ] as const).map(([label,on,patch])=><div key={label} className="studio-row">{label}<StudioSwitch label={label} checked={on}
            disabled={label==='独立代码审核'&&info?.profile==='delivery'} onChange={()=>preview(patch)}/></div>)}
        </div>
        <small className="wb-sub">精简开发会把获批的单个源码文件（最多 12 KiB）发给开发模型，校验修改位置后写入。多文件、组件和返修任务仍在工作区执行。测试与评审要求保持不变。</small>
        <small className="wb-sub">预设保留已有覆盖项。仅执行已配置且适用的检查。移除获批用例所需的检查时必须重新规划。</small>
      </details>
      <details><summary>项目审核规范 · Markdown</summary>
        <textarea rows={6} value={rules} placeholder="补充本项目的约定和审核重点" onChange={e=>setRules(e.target.value)}/></details>
      <details><summary>高级配置 · YAML</summary>
        <textarea aria-label="YAML" rows={10} value={text} spellCheck={false} onChange={e=>setText(e.target.value)}/>
        <div className="wb-actions"><button type="button" onClick={()=>preview()}>校验并预览</button>
          <button type="button" onClick={()=>preview(undefined,'version: 3\npreset: standard\n')}>恢复默认</button>
          <button type="button" onClick={download}>导出</button>
          <label className="db-import">导入配置<input type="file" aria-label="导入配置" accept=".yaml,.yml" onChange={async e=>{const f=e.target.files?.[0];if(f&&f.size<=131072)await preview(undefined,await f.text());else setMessage('文件不得超过 128 KiB');}}/></label>
        </div>
      </details>
      <details><summary>查看生效配置与变更</summary>
        <pre className="wb-pre">{describe(data?.changes)}</pre>
        <pre className="wb-pre">{describe(v)}</pre></details>
    </fieldset>}
  </DetailModal>;
}
