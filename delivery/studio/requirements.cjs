'use strict';
const {requireThat}=require('../protocol.cjs');

// Only user statements change scope. Treat assistant suggestions as proposals.
// Explicit round references avoid fuzzy matching or dropping unrelated constraints.
function scopeOf(talk) {
  const scope=[],changes=[];
  requireThat(talk.messages.length%2===0,'讨论轮次不完整');
  for(let i=0;i<talk.messages.length;i+=2){
    const round=i/2+1,user=talk.messages[i],answer=talk.messages[i+1];
    requireThat(user.role==='user'&&answer.role==='assistant','讨论缺少用户输入或回复');
    const proof=answer.invocation;
    if(proof)requireThat((!talk.project||proof.project===talk.project)&&proof.round===round&&
      (!talk.thread||i<talk.messages.length-2||proof.thread===talk.thread),'项目或讨论线程不匹配');
    const files=(user.files||[]).map(({id,name})=>({id,name}));
    const text=user.text.trim();
    const op=/^(撤回|替换|修订|解决冲突)\s*第?\s*(\d+)\s*轮\s*(?:[：:]\s*([\s\S]+))?$/.exec(text);
    const state=/^(?:冲突|待确认)[：:]/.test(text)?'pending':/^确认[：:]/.test(text)?'confirmed':'active';
    const item={round,files,state,text};
    if(op){
      const prior=scope[Number(op[2])-1];
      requireThat(prior&&!prior.changedAt,'请引用有效的历史轮次');
      requireThat(op[1]==='撤回'||op[3]?.trim(),'请补全本轮变更内容');
      prior.changedAt=round;
      prior.state=op[1]==='撤回'?'withdrawn':'replaced';
      item.text=op[3]||'';
      if(op[1]==='撤回')item.state='withdrawn';
      changes.push({round,action:op[1],source:prior.round});
    }
    scope.push(item);
  }
  return {scope,changes,pending:scope.filter(s=>s.state==='pending').map(s=>s.round)};
}
function fromTalk(talk,version){
  requireThat(talk.version===version,'讨论版本冲突，请刷新');
  requireThat(talk.status==='idle'&&talk.messages.at(-1)?.role==='assistant','请先完成讨论');
  requireThat(!talk.draft.trim()&&!talk.files?.length,'请先处理未发送的草稿与附件');
  const {scope,changes,pending}=scopeOf(talk);
  requireThat(!pending.length,'仍有待确认项或未决冲突：第 '+pending.join('、')+' 轮');
  const active=scope.filter(s=>['active','confirmed'].includes(s.state));
  requireThat(active.length,'没有有效的需求');
  const refs=active.flatMap(s=>s.files.map(f=>'第 '+s.round+' 轮 '+f.name+' ('+f.id+')'));
  const note=[active[0].text.split('\n')[0].slice(0,80)||'需求讨论',
    '有效需求（拆分任务和验收点时注明来源轮次）\n'+active.map(s=>'第 '+s.round+' 轮 '+s.text).join('\n'),
    changes.length&&'范围变更\n'+changes.map(c=>'第 '+c.round+' 轮'+c.action+'第 '+c.source+' 轮').join('\n'),
    refs.length&&'本地附件索引（仅供回到原讨论查看）\n'+refs.join('\n'),
    '待核实的讨论建议，尚未采纳\n'+talk.messages.at(-1).text].filter(Boolean).join('\n\n');
  requireThat(note.length<100000,'请先在原讨论精简有效要求');
  return {note,discussion:{id:talk.id,version}};
}

function route(plan={}){
  const visual=new Set((plan.behaviors||[]).filter(b=>b.ui?.kind&&b.ui.kind!=='none').map(b=>b.id));
  const uiTasks=(plan.tasks||[]).filter(t=>t.behaviors?.some(s=>visual.has(s))).map(t=>t.id);
  const skill={web:'devbaton-web',arkui:'devbaton-mobile',qt:'devbaton-qt'}[plan.platform];
  return {roles:['requirements','implementation','verification','review'],uiTasks,
    guidance:uiTasks.length?['devbaton-design',...(skill?[skill]:[])]:[]};
}
module.exports={fromTalk,route,scopeOf};
