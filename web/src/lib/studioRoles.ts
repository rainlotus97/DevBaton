import {useEffect,useState} from 'react';
import {studioCall} from '../components/QuickDiscussion';
import defaults from '../../../delivery/core/studio-roles.json';

export type RoleKey=keyof typeof defaults;
export type RoleMember={name:string;description:string;provider:string;model:string};
export type StudioRole=RoleMember&{editable:boolean;reason:string;effort:string;members?:RoleMember[];enabled?:boolean};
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
