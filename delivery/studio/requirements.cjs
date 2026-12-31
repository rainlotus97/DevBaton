'use strict';
const {requireThat}=require('../protocol.cjs');

function fromTalk(talk,version){
  requireThat(talk.version===version,'讨论版本冲突，请刷新');
  requireThat(talk.status==='idle'&&talk.messages.at(-1)?.role==='assistant','请先完成讨论');
  requireThat(!talk.draft.trim()&&!talk.files?.length,'请先处理未发送的草稿与附件');
  const [user,answer]=talk.messages.slice(-2);
  requireThat(user?.role==='user','讨论缺少用户输入');
  const refs=(user.files||[]).map(f=>f.name+' ('+f.id+')');
  const note=[talk.title,talk.summary&&'讨论摘要\n'+talk.summary,'本轮要求\n'+user.text,
    refs.length&&'本地附件索引（仅供回到原讨论查看）\n'+refs.join('\n'),
    '待核实的讨论建议，尚未采纳\n'+answer.text].filter(Boolean).join('\n\n');
  requireThat(note.length<100000,'请先在原讨论生成精简摘要');
  return {note,discussion:{id:talk.id,version}};
}

function route(plan={}){
  const visual=new Set((plan.behaviors||[]).filter(b=>b.ui?.kind&&b.ui.kind!=='none').map(b=>b.id));
  const uiTasks=(plan.tasks||[]).filter(t=>t.behaviors?.some(s=>visual.has(s))).map(t=>t.id);
  const skill={web:'devbaton-web',arkui:'devbaton-mobile',qt:'devbaton-qt'}[plan.platform];
  return {roles:['requirements','implementation','verification','review'],uiTasks,
    guidance:uiTasks.length?['devbaton-design',...(skill?[skill]:[])]:[]};
}
module.exports={fromTalk,route};
