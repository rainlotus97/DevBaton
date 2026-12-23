import {useEffect, useState} from 'react';
import type {ProjectInfo, RoleModels, RunSummary, WorkbenchViewDeps} from '../types';
import {bi} from './i18n';

import registry from '../../../delivery/core/executors.json';
const names:Record<string,string> = {pi:'内置 Pi',...Object.fromEntries(Object.entries(registry.cli).map(([id,p])=>[id,p.name]))};

// Alias names stay stable in draft payloads. A policy edits only the primary
// alias for a role, never a reassignment or an existing run's snapshot.
export function useRoleModels(id:string, deps:WorkbenchViewDeps, initial?:ProjectInfo|null,
  invalidate?:()=>void) {
  const [current,setCurrent] = useState<{id:string; info:ProjectInfo|null}>();
  useEffect(()=>{
    if (!deps.openModels || !id) return;
    let seq=0;
    async function load() {
      const ticket=++seq;
      const info=await deps.wf.projectInfo(id).catch(()=>null);
      if(ticket===seq) setCurrent({id,info});
    }
    const changed=(e:Event)=>{
      if ((e as CustomEvent).detail.projectId!==id) return;
      invalidate?.();
      void load();
    };
    window.addEventListener('devbaton-models-saved',changed);
    void load();
    return ()=>{seq++;window.removeEventListener('devbaton-models-saved',changed);};
  },[id,deps]);
  const policy = current?.id===id ? current.info : initial;
  return (role:keyof RoleModels, run?:RunSummary|null)=>{
    if(!run&&role==='planner'&&policy?.needsLeadChoice)return bi('请重新选择主 Agent','Select a new lead agent');
    if(!run&&role==='planner'&&policy?.piLeadModel)return '内置 Pi · '+policy.piLeadModel;
    const mode=(run?run.modelModes:policy?.modelModes)?.[role];
    const entry=(run ? run.modelRoles : policy?.modelRoles)?.[role];
    if(!entry || run?.sessionMode || mode==='unbound' || (mode==='custom' && entry.binding!=='cli'))return '';
    const provider=names[entry.provider] || entry.provider;
    if(entry.provider==='pi')return provider+' · '+entry.model+(role==='developer'?(entry.multiFile?' · 多文件':' · 单文件'):' · 独立核验');
    return provider+' · '+(entry.model || bi('默认模型','CLI default'))+' · '+entry.effort;
  };
}
