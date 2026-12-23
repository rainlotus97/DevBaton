import React,{useEffect,useRef,useState} from 'react';
import type {PlannerTool} from '../types';

export function useAgentStream(project:string,id:string,version:number,changed:()=>void,binding?:string) {
  const [live,setLive]=useState(false);
  const [feed,setFeed]=useState<{version:number;text:string;tools:PlannerTool[]}>({version:0,text:'',tools:[]});
  const current=useRef({version,changed});
  current.current={version,changed};
  useEffect(()=>{
    if(!id || !window.EventSource)return;
    const params=new URLSearchParams({briefId:id});
    if(binding)params.set('binding',binding);
    const stream=new EventSource('/workflows/'+encodeURIComponent(project)+'/brief-events?'+params);
    let state={version:0,text:'',tools:[] as PlannerTool[]},frame=0;
    stream.onopen=()=>setLive(true);
    stream.onerror=()=>setLive(false);
    stream.onmessage=e=>{
      let data;
      try { data=JSON.parse(e.data) }catch{return}
      if(data.version<state.version)return;
      if(data.type==='snapshot'||data.type==='changed'){
        state={version:data.version,text:data.text||'',tools:data.tools||[]};
        if(data.version>current.current.version) current.current.changed();
      }else if(data.version===state.version){
        if(data.type==='text')state={...state,text:state.text+data.text};
        if(data.type==='tool'){
          const tools=new Map(state.tools.map(t=>[t.id,t]));
          tools.set(data.tool.id,data.tool);
          state={...state,tools:[...tools.values()]};
        }
      }
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;setFeed(state)});
    };
    return ()=>{stream.close();cancelAnimationFrame(frame);setLive(false);setFeed({version:0,text:'',tools:[]})};
  },[project,id,binding]);
  return {live,feed};
}

const names:Record<string,string>={project_memory:'读取项目记忆',propose_dispatch:'建议启动任务',read_material:'读取已选资料',task_board:'查询任务看板',command_execution:'终端命令',web_search:'搜索资料',mcp_tool_call:'MCP 工具',file_change:'文件变更',Read:'读取文件'};
const statuses:Record<string,string>={running:'进行中',done:'已完成',failed:'失败',interrupted:'已中断'};
export function Activity({tools=[],active=false}:{tools?:PlannerTool[];active?:boolean}){
  const running=tools.some(t=>t.status==='running');
  const failed=tools.filter(t=>t.status==='failed').length;
  if(!tools.length)return null;
  return <details className="db-disclosure db-tools" open={active&&running}>
    <summary>{tools.length} 次工具调用 · {running?'执行中':failed?failed+' 次失败':'查看记录'}</summary>
    {tools.map(t=><div className="db-tool-step" key={t.id}><span>{names[t.name]||t.name}</span>
      <small className={t.status==='failed'?'asset-warn':'wb-sub'}>{statuses[t.status]||'状态未知'}</small></div>)}
  </details>;
}
