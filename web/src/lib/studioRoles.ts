import {useEffect,useState} from 'react';
import {studioCall} from '../components/QuickDiscussion';
import defaults from '../../../delivery/core/studio-roles.json';

export type RoleKey=keyof typeof defaults;
export type RoleMember={name:string;description:string;provider:string;model:string};
export type StudioRole=RoleMember&{editable:boolean;reason:string;effort:string;members?:RoleMember[];enabled?:boolean;budget?:number};
export type StudioRoles=Record<RoleKey,StudioRole>;
export type RoleSettings={version:string;roles:StudioRoles;defaults:StudioRoles;writable:boolean};
export const defaultStudioRoles=Object.fromEntries(Object.entries(defaults).map(([key,item])=>
  [key,{...item,editable:false,reason:'',provider:key==='delivery'?'rule':'',model:'',effort:'',enabled:false,members:[] as RoleMember[]}])) as StudioRoles;

export function useStudioRoles(projectId:string):StudioRoles{
  const [data,set]=useState<{projectId:string;roles:StudioRoles}>();
  useEffect(()=>{
    if(!projectId)return;
    let seq=0;
    const reload=()=>{
      const ticket=++seq;
      studioCall<RoleSettings>(projectId,'roles.get').then(result=>{
        if(ticket===seq&&result?.roles)set({projectId,roles:result.roles});
      }).catch(()=>{ /* Keep the current project's defaults when its service is offline. */ });
    };
    const changed=(event:Event)=>{
      const value=(event as CustomEvent).detail;
      if(value?.projectId!==projectId)return;
      if(value.roles){seq++;set({projectId,roles:value.roles})}
      else reload();
    };
    window.addEventListener('devbaton:roles',changed);
    window.addEventListener('devbaton-models-saved',changed);
    reload();
    return ()=>{seq++;window.removeEventListener('devbaton:roles',changed);window.removeEventListener('devbaton-models-saved',changed)};
  },[projectId]);
  return data?.projectId===projectId?data.roles:defaultStudioRoles;
}

export function preferredEngine(...ordered:(string|undefined|null)[]){
  let device:string|null=null;
  try{device=localStorage.getItem('devbaton.device.engine')}catch{}
  return [...ordered,device].map(e=>e==='agy-cli'?'agy':e)
    .find(e=>e&&['codex','agy','claude','harness'].includes(e))||'codex';
}

export type Invocation={requestedModel?:string;sentModel?:string;reportedModel?:string;
  modelSource?:string;model?:string;round?:number;provider?:string;usageSource?:string;
  tokens?:{input:number;output:number}};
export function modelSummary(item:Invocation){
  const actual=item.reportedModel||(item.modelSource==='reported'?item.model:'');
  const request=item.requestedModel||item.sentModel||(item.modelSource==='configured'?item.model:'');
  const usage=item.tokens&&item.usageSource!=='unknown'?
    '实报 '+(item.tokens.input+item.tokens.output).toLocaleString()+' tokens':'用量未知';
  return [item.round&&'第 '+item.round+' 轮',request&&'指定 '+request,
    actual?'回报 '+actual:request?'未核实':'型号未知',usage].filter(Boolean).join(' · ');
}
