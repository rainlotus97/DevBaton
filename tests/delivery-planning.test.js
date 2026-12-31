const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { zipSync } = require('fflate');
const { git } = require('../delivery/git.cjs');
const { artifacts } = require('../delivery/protocol.cjs');
const { planningTools, taskTest, extract } = require('../delivery/planning.cjs');
const { requirementTools } = require('../delivery/requirements.cjs');
const { exampleTasks } = require('../delivery/examples/demo/draft.cjs');
const key = ({briefId, version}) => ({briefId, version});

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'brief-'));
  const db = new DatabaseSync(':memory:');
  const repo = path.join(dir,'repo');
  await git(dir,['init','-b','main',repo]);
  fs.writeFileSync(path.join(repo,'View.tsx'),'<div data-testid="confirm"></div>');
  await git(repo,['add','.']);
  await git(repo,['commit','-m','seed']);
  const sha = await git(repo,['rev-parse','HEAD']);
  const config = {repo, project:'alert-settings-demo',platform:'web',requiredChecks:['functional','review'],
    caseLibrary:{demo:true,path:'page-cases.json'},testIds:{files:['View.tsx']},defaultAgent:'dev',reviewAgent:'critic',planningAgent:'design',
    agents:{dev:{provider:'codex'},light:{role:'developer',provider:'claude'},critic:{role:'review',provider:'codex'},
      design:{role:'planner',readOnly:true,command:process.execPath,args:[path.join(dir,'fixture.cjs')]}}};
  const blobs = artifacts(path.join(dir,'artifacts'));
  const drafts = requirementTools(db,blobs);
  const service = () => ({call:async (name,args)=>drafts[name].call(args)});
  const planning = planningTools(db,config,blobs,{service,verifyComponents:()=>{},importComponent:async (_,itemId)=>{
    const ir = blobs.put('ir',{root:{id:itemId,children:[{id:'child',name:'alert'}]}});
    const manifest = {name:itemId,files:{ir}};
    return {manifest,ref:blobs.put('ui-forge/component',manifest)};
  }});
  t.after(()=>{planning.close();db.close();fs.rmSync(dir,{force:true,recursive:true});});
  const call = async (name,args={}) => (planning.tools[name] || drafts[name]).call(args);
  return {call,dir,db,config,plan:exampleTasks(sha)};
}

test('pin multiple designs and original DOCX bytes, preview selectively, reject unknown sources and stale turns',async t=>{
  const {call,plan}=await setup(t);
  const doc = Buffer.from(zipSync({'word/document.xml':Buffer.from('<w:p><w:t>保存 &amp; 查看</w:t></w:p>')})).toString('base64');
  const text='a'.repeat(5999)+'😀'.repeat(4000);
  const item=await call('create_brief',{input:{files:[{name:'brief.docx',base64:doc},{name:'long.md',text}],
    designs:[{itemId:'card',use:'component'},{itemId:'view',use:'page'},{itemId:'card'}]}});
  const c=await call('brief_context',key(item));
  assert.match(c.rules,/TypeScript/);
  assert.ok(c.controls.includes('confirm'));
  assert.deepEqual(c.developers,['dev','light']);
  assert.equal(c.sources.length,4);
  assert.match(c.sources[0].preview,/保存 & 查看/);
  assert.equal(c.sources[1].more,'read_brief_source');
  const source={briefId:item.briefId,sourceId:'doc2'};
  const part=await call('read_brief_source',source);
  assert.equal(part.next,5999);
  assert.ok((await call('read_brief_source',{...source,offset:part.next})).text.startsWith('😀'));
  assert.equal((await call('read_brief_source',{...source,sourceId:'doc1',raw:true})).base64,doc);
  const reply={message:'检查',plan};
  const answer=()=>call('answer_brief',{...key(item),reply});
  await assert.rejects(answer,/关联设计/);
  plan.behaviors[0].ui.bindings=c.sources.slice(2).map(s=>({instance:s.id,node:s.root,event:'展示'}));
  plan.behaviors[0].sources=['made-up'];
  await assert.rejects(answer,/未知资料/);
  plan.behaviors[0].sources=['doc1'];
  plan.tasks[0].agent='critic';
  await assert.rejects(answer,/独立/);
  plan.tasks[0].agent='light';
  plan.tasks[0].dependsOn=['guide'];
  await assert.rejects(answer,/cycle|cyclic/i);
  plan.tasks[0].dependsOn=[];
  plan.tasks[0].kind='component';
  const saved=await answer();
  await assert.rejects(answer,/已更新/);
  assert.deepEqual(saved.original,item.original);
  assert.equal((await call('list_drafts')).drafts.length,0);
  const scoped=taskTest(saved.plan,'guide');
  assert.deepEqual(scoped.cases.map(t=>t.id),['save-and-reopen']);
  assert.equal(scoped.tasks[0].agent,'light');
  assert.throws(()=>taskTest(saved.plan,'unknown'),/用例/);
});

test('replan after manual edits keeps draft history, refuses to overwrite a newer human save',async t=>{
  const {call,plan}=await setup(t);
  const item=await call('create_brief',{input:{note:'原始输入'}});
  const proposal=await call('answer_brief',{...key(item),reply:{message:'建议',plan}});
  const saved=await call('adopt_plan',key(proposal));
  const {draftId,draft}=saved;
  draft.tasks[0].title='用户指定';
  await call('update_draft',{draftId,version:1,draft});
  const latest=()=>call('get_brief',{briefId:item.briefId});
  const turn=await call('brief_turn',{...key(await latest()),message:'改标题'});
  const revised=await call('answer_brief',{...key(turn),reply:{message:'完成',changes:{title:'调整'}}});
  assert.equal(revised.plan.tasks[0].title,'用户指定');
  assert.equal(revised.digest,item.digest);
  await call('update_draft',{draftId,version:2,draft:{...draft,title:'手动更新'}});
  await assert.rejects(call('adopt_plan',key(revised)),/Draft changed/);
  await assert.rejects(call('brief_turn',key(await latest())),/手动/);
  const fresh=await call('brief_turn',{...key(await latest()),refresh:true});
  assert.equal(fresh.plan.title,'手动更新');
  assert.equal(fresh.original.note,'原始输入');
  assert.equal((await call('get_draft',{draftId,version:1})).draft.title,plan.title);
});

test('local planner uses an isolated copy, can be stopped and restarted, never auto-adopts',async t=>{
  const {call,dir,plan}=await setup(t);
  fs.writeFileSync(path.join(dir,'fixture.cjs'),[
    "const fs=require('fs');const card=JSON.parse(fs.readFileSync(0,'utf8').trim().split('\\n').at(-1));",
    "if(!fs.existsSync('paths.json')||fs.existsSync('View.tsx')||!fs.readFileSync(card.sources[0].more,'utf8').endsWith('END')) process.exit(1);",
    "console.log(JSON.stringify({message:'规划完成',plan:"+JSON.stringify(plan)+"}));"
  ].join('\n'));
  const item=await call('create_brief',{input:{files:[{name:'story.txt',text:'a'.repeat(8000)+'END'}]}});
  const running=await call('brief_turn',{...key(item),agent:'design'});
  await assert.rejects(call('answer_brief',{...key(running),reply:{message:'冲突'}}),/进行中/);
  const stopped=await call('stop_planning',key(running));
  const again=await call('brief_turn',{...key(stopped),agent:'design'});
  let current=again;
  for(let i=0;i<100 && current.busy;i++){
    await new Promise(resolve=>setTimeout(resolve,50));
    current=await call('get_brief',{briefId:item.briefId});
  }
  assert.equal(current.proposed,true,current.error);
  assert.equal(current.messages.at(-1).usage.role,'planner');
  assert.equal((await call('list_drafts')).drafts.length,0);
});

test('extract text from a PDF and reject empty or non-text documents',async()=>{
  const stream='BT /F1 12 Tf 20 100 Td (Review document) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let pdf='%PDF-1.4\n',table='xref\n0 6\n0000000000 65535 f \n';
  for (const [i,obj] of objects.entries()){
    table+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  }
  pdf+=table+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+pdf.length+'\n%%EOF';
  assert.match(await extract('product.pdf',Buffer.from(pdf)),/Review document/);
  await assert.rejects(extract('empty.md',Buffer.from('   ')),/文字/);
  await assert.rejects(extract('data.bin',Buffer.from([0])),/UTF/);
});

test('large plans are indexed, case references hydrate pinned steps, compact replies avoid resending plans',async t=>{
  const {call,plan}=await setup(t);
  const item=await call('create_brief',{input:{note:'原始记录'.repeat(2000)}});
  const initial=await call('brief_context',key(item));
  assert.equal(initial.note.more.name,'note');
  const row=initial.library[0];
  assert.equal(row.id,'save-and-reopen');
  plan.cases[0]={id:'save-and-reopen',owner:'guide',libraryId:row.id};
  plan.behaviors[0].flow='第一步'.repeat(2200);
  const result=await call('answer_brief',{...key(item),compact:true,reply:{message:'方案',plan}});
  assert.equal(result.plan,undefined);
  const context=await call('brief_context',key(result));
  assert.ok(JSON.stringify(context).length<JSON.stringify(plan).length);
  const ref=context.plan.cases[0].more;
  const data=await call('read_brief_section',{...key(result),name:ref.name,rowId:ref.rowId});
  const hydrated=JSON.parse(data.text);
  assert.equal(hydrated.pageSource.caseId,row.id);
  assert.ok(hydrated.steps.length);
  const changed=await call('answer_brief',{...key(result),reply:{message:'变更',changes:{title:'重新分组'}}});
  assert.deepEqual(changed.plan.cases[0],hydrated);
  assert.equal(changed.plan.behaviors[0].flow,plan.behaviors[0].flow);
});

test('search references resolve to pinned documents, IR nodes and cases even in later turns',async t=>{
  const {call,plan}=await setup(t);
  const source=await call('create_brief',{input:{files:[{name:'Acceptance.md',text:'持久化'}]}});
  const docs=await call('search_brief_resources',{kind:'document',query:'accep'});
  assert.equal(docs.items[0].ref.fromBriefId,source.briefId);
  const {items}=await call('search_brief_resources',{kind:'ir',parent:{itemId:'card'},query:'alert'});
  assert.equal(items[0].ref.node,'child');
  const library=await call('search_brief_resources',{kind:'case',query:'save-and'});
  const item=await call('create_brief',{input:{references:[docs.items[0].ref,items[0].ref,library.items[0].ref]}});
  const card=await call('brief_context',key(item));
  assert.deepEqual(card.references.map(row=>row.kind),['document','ir','case']);
  assert.ok(card.sources.find(row=>row.preview==='持久化'));
  assert.deepEqual(card.references[1],{kind:'ir',node:'child',sourceId:'ui1',name:'card',label:'alert'});
  const turn=async references=>call('brief_turn',{...key(item),references});
  await assert.rejects(turn([{...items[0].ref,node:'absent'}]),/节点/);
  await assert.rejects(turn([{...items[0].ref,sha256:'changed'}]),/设计已变化/);
  await assert.rejects(turn([{...library.items[0].ref,sha256:'changed'}]),/用例已变化/);
  const second=await call('brief_turn',{...key(item),references:[{kind:'design',itemId:'page'}],
    files:[{name:'extra.txt',text:'补充要求'}]});
  assert.deepEqual(second.original,item.original);
  assert.equal(second.digest,item.digest);
  assert.equal((await call('read_brief_source',{briefId:item.briefId,sourceId:'doc2'})).text,'补充要求');
  plan.behaviors[0].ui.bindings=[{instance:'ui1',node:'child',event:'显示'},{instance:'ui2',node:'page',event:'展示'}];
  plan.behaviors[0].sources=['doc1','doc2'];
  const proposal=await call('answer_brief',{...key(second),reply:{message:'组合',plan}});
  assert.equal(proposal.plan.components.length,2);
  const task=await call('search_brief_resources',{...key(proposal),kind:'work',query:'guide'});
  assert.equal(task.items[0].ref.id,'guide');
  await assert.rejects(call('search_brief_resources',{...key(item),kind:'work'}),/已更新/);
  const third=await call('brief_turn',{...key(proposal),references:[task.items[0].ref]});
  assert.ok((await call('brief_context',key(third))).references.some(r=>r.kind==='task' && r.id==='guide'));
});

test('same-name references keep turn identity and draft-based planning pins one design even with an IR reference',async t=>{
  const {call,plan}=await setup(t);
  const saved=await call('create_draft',{draft:plan});
  const token='@【alert】';
  const ref=itemId=>({kind:'ir',itemId,node:'child',token});
  const item=await call('create_brief',{input:{draftId:saved.draftId,version:1,note:token,
    references:[{kind:'design',itemId:'a'},ref('a')]}});
  assert.equal(item.original.components.length,1);
  assert.equal(item.plan.components.length,1);
  const second=await call('brief_turn',{...key(item),message:token,references:[ref('b')]});
  const third=await call('brief_turn',{...key(second),message:token,references:[ref('b')]});
  const card=await call('brief_context',key(third));
  assert.equal(card.references[card.noteRefs[1]].sourceId,'ui1');
  assert.deepEqual(card.messages.map(m=>card.references[m.refs[0]].sourceId),['ui2','ui2']);
  await assert.rejects(call('answer_brief',{...key(third),reply:{message:'未关联',plan}}),/关联设计/);
  const task=(await call('search_brief_resources',{...key(third),kind:'task',query:'guide'})).items[0];
  plan.tasks[0].title='修改后的任务';
  await call('update_draft',{draftId:saved.draftId,version:1,draft:plan});
  await assert.rejects(call('brief_turn',{...key(third),message:'引用过期的任务',references:[task.ref]}),/已失效/);
});

test('large fan-in graphs are indexed by byte budget and prioritize the selected task',async t=>{
  const {call,plan}=await setup(t);
  for(let i=0;i<110;i++){
    plan.tasks.push({id:'unit'+i,paths:['file'+i],behaviors:['save-mode'],title:'第'+i+'项',dependsOn:plan.tasks.map(t=>t.id)});
  }
  const saved=await call('create_draft',{draft:plan});
  const item=await call('create_brief',{input:{draftId:saved.draftId,version:1}});
  const turn=await call('brief_turn',{...key(item),message:'调整最后一个任务',references:[{kind:'task',id:'unit109'}]});
  const context=await call('brief_context',key(turn));
  assert.ok(Buffer.byteLength(JSON.stringify(context.plan))<9000);
  assert.equal(context.plan.tasks[0].id,'unit109');
  const {name,rowId}=context.plan.index.tasks.more;
  const page=await call('read_brief_section',{...key(turn),name,rowId});
  assert.ok(page.next);
  const row=await call('read_brief_section',{...key(turn),name:'tasks',rowId:'unit109'});
  assert.equal(JSON.parse(row.text).dependsOn.length,111);
});

test('mandatory Story and IR/SR cases are reviewed as one revision, with immutable acceptance criteria',async t=>{
  const {call,db,config}=await setup(t);
  const {verify}=require('../delivery/document-policy.cjs');
  config.v3=require('../delivery/workflow-config.cjs').resolve({documents:{story:'required',cases:'required',storyTemplate:'说明目录绑定的职责'}});
  const plan=structuredClone(require('../docs/examples/first-run-plan.json'));
  const item=await call('create_brief',{input:{note:plan.behaviors[0].requirement}});
  const propose=()=>call('answer_brief',{...key(item),reply:{message:'请核对',plan}});
  const b=plan.behaviors[0],architecture=b.architecture;
  b.architecture='待补充';
  await assert.rejects(propose,/architecture/);
  b.architecture=architecture;
  const steps=plan.cases[0].steps,assertion=steps.pop();
  steps.push({action:'visible',testId:assertion.testId});
  await assert.rejects(propose,/实际状态断言/);
  steps[steps.length-1]=assertion;
  const proposal=await propose();
  assert.throws(()=>verify(db,config,proposal.plan,''),/未确认/);
  const {draftId}=await call('adopt_plan',key(proposal));
  const {draft}=await call('get_draft',{draftId,version:1});
  verify(db,config,draft,draftId);
  draft.cases[0].expected='篡改预期';
  assert.throws(()=>verify(db,config,draft,draftId),/已修改/);
});

test('off adds no prompt, optional generation requires an explicit decision for each active document',()=>{
  const docs=require('../delivery/document-policy.cjs');
  assert.equal(docs.instructions({}),'');
  const config={v3:require('../delivery/workflow-config.cjs').resolve({documents:{story:'auto',cases:'auto'}})};
  const story={generate:false,reason:'单处文案修改'};
  assert.throws(()=>docs.compile(config,{}, {story}),/documents.cases/);
  assert.equal(docs.compile(config,{}, {story,cases:story}).cases.generate,false);
});

test('approved sample exports one Story and a blank IR/SR suite with the same stable case ids',()=>{
  const plan=require('../docs/examples/first-run-plan.json');
  const {briefDocument}=require('../delivery/panel/documents.js');
  const {exportXlsx}=require('../delivery/export-xlsx.cjs');
  const {unzipSync,strFromU8}=require('fflate');
  const story=briefDocument({plan,version:1},'Story');
  assert.doesNotMatch(story,/待补充/);
  const file=exportXlsx({draft:plan,mode:'blank'});
  const xml=strFromU8(unzipSync(Buffer.from(file.base64,'base64'))['xl/worksheets/sheet1.xml']);
  assert.equal(file.count,2);
  for(const c of plan.cases){
    assert.ok(story.includes(c.id)&&xml.includes(c.id)&&xml.includes(c.sr));
    assert.ok(xml.includes(c.precondition)&&xml.includes(c.expected));
  }
  assert.match(xml,/mergeCell ref="D2:D3"/);
  assert.match(xml,/Pass,Failed,Block/);
});

test('required IR/SR metadata survives library hydration without replacing approved steps or expected values', async t => {
  const {call,config} = await setup(t);
  config.v3 = require('../delivery/workflow-config.cjs').resolve({documents:{cases:'required'}});
  const plan = structuredClone(require('../docs/examples/first-run-plan.json'));
  const original = plan.cases[0];
  const library = {version:'uiforge/page-cases/v1',cases:[original]};
  fs.writeFileSync(path.join(config.repo,'cases.json'),JSON.stringify(library));
  await git(config.repo,['add','cases.json']);
  await git(config.repo,['commit','-m','approved cases']);
  config.caseLibrary={path:'cases.json'};
  const item = await call('create_brief',{input:{note:plan.behaviors[0].requirement}});
  const {steps,expected,...metadata}=original;
  plan.cases[0]={...metadata,libraryId:original.id,steps:[],expected:'不得覆盖库中的预期',status:'PASS'};
  const context=await call('brief_context',key(item));
  assert.match(context.rules,/复用 libraryId/);
  const propose=()=>call('answer_brief',{...key(item),reply:{message:'复用已核对步骤',plan}});
  const result=await propose();
  const hydrated=result.plan.cases[0];
  assert.equal(hydrated.pageSource.caseId,original.id);
  assert.equal(hydrated.status,undefined);
  for (const [key,value] of Object.entries(original)) assert.deepEqual(hydrated[key],value);
  await require('../delivery/page-cases.cjs').verifySources({...config,checks:{functional:{mode:'web'}}},result.plan);
  const {draft}=await call('get_draft',{draftId:(await call('adopt_plan',key(result))).draftId});
  assert.equal(draft.cases[0].sr,original.sr);
  assert.deepEqual(draft.cases[0].steps,steps);
  assert.equal(draft.cases[0].expected,expected);
});

test('PNG is opt-in and metered, unstyled HTML and CSS remain inert sources',async t=>{
  const {call}=await setup(t);
  const {encodePng}=require('../packages/verifier/png-diff.js');
  const png=encodePng(4,3,Buffer.alloc(48,255)).toString('base64');
  const files=[{name:'screen.PNG',base64:png},{name:'widget.html',text:'<button>打开</button><script>alert(1)</script>'},
    {name:'widget.css',text:'button{color:red}'}];
  const item=await call('create_brief',{input:{files}});
  const context=await call('brief_context',key(item));
  assert.match(context.sources[0].preview,/4 × 3/);
  assert.match(context.sources[1].preview,/不设像素基准/);
  assert.match(context.sources[2].preview,/选择器/);
  assert.ok(!JSON.stringify(context).includes(png));
  const result=await call('read_brief_source',{...key(item),sourceId:'doc1',detail:'image'});
  assert.equal(result.base64,png);
  const updated=await call('brief_context',key(item));
  assert.equal(updated.designUsage.imageBytes,Buffer.from(png,'base64').length);
  await assert.rejects(async()=>call('read_brief_source',{...key(item),sourceId:'doc2',detail:'image'}),/PNG/);
  await assert.rejects(call('create_brief',{input:{files:[{name:'fake.png',text:'no'}]}}),/PNG/);
});

test('required documents reject nested placeholders, pasted sections and duplicate automation',()=>{
  const docs=require('../delivery/document-policy.cjs');
  const config={v3:require('../delivery/workflow-config.cjs').resolve({documents:{story:'required',cases:'required'}})};
  const draft=structuredClone(require('../docs/examples/first-run-plan.json'));
  const b=draft.behaviors[0], design=b.codeDesign;
  b.codeDesign={...design,missing:'TODO'};
  assert.throws(()=>docs.compile(config,draft),/codeDesign/);
  b.codeDesign=[b.architecture+' '];
  assert.throws(()=>docs.compile(config,draft),/重复/);
  b.codeDesign=design;
  const [first,second]=draft.cases;
  second.steps=first.steps;
  second.precondition=first.precondition;
  assert.throws(()=>docs.compile(config,draft),/自动化步骤重复/);
});

test('proposal pins reused checks, shows declared gaps and blocks adoption until covered',async t=>{
  const {call,plan,db,config}=await setup(t);
  const assets=require('../delivery/verify/assets.cjs');
  const row=structuredClone(plan.cases[0]);
  row.steps.push({action:'value',testId:'mode',value:'all'});
  const save=(revision,value)=>assets.manage(db,config,{action:'save',revision,replace:true,
    suite:{version:'uiforge/page-cases/v1',cases:[value]}});
  save(0,row);
  const item=await call('create_brief',{input:{note:'Keep saved changes on refresh'}});
  save(1,{...row,expected:'changed elsewhere'});
  const card=await call('brief_context',key(item));
  assert.equal(card.projectCases[0].expected,row.expected);
  assert.ok(!card.projectCases[0].steps);
  plan.cases[0]={id:row.id,owner:row.owner,projectCaseId:row.id};
  plan.behaviors[0].risks=['permission'];
  const proposal=await call('answer_brief',{...key(item),reply:{message:'check me',plan}});
  const read=await call('get_brief',{briefId:item.briefId});
  assert.equal(read.plan.cases[0].expected,row.expected);
  assert.deepEqual(read.plan.cases[0].steps,row.steps);
  assert.equal(read.testCoverage.groups[0].required.length,1);
  await assert.rejects(call('adopt_plan',key(proposal)),/已声明的风险/);
  const updated=await call('answer_brief',{...key(proposal),reply:{message:'permission not in scope',
    changes:{behaviors:[{...plan.behaviors[0],risks:['persistence']}]}}});
  assert.ok((await call('adopt_plan',key(updated))).draftId);
});

test('immutable scoped source hints share Git metadata and never include uncommitted bodies or links',async t=>{
  const {config:{repo}}=await setup(t);
  const source=require('../delivery/source-context.cjs');
  for(const [name,text] of Object.entries({'View.tsx':"import {save} from './store';\nexport function View(){}",
    'View.test.ts':'test()', 'store.ts':'export const save=1;', 'private-key.ts':'unsafe','extra.ts':'extra'}))
    fs.writeFileSync(path.join(repo,name),text);
  fs.symlinkSync('store.ts',path.join(repo,'link.ts'));
  await git(repo,['add','.']);
  await git(repo,['commit','-m','sample']);
  const baseSha=await git(repo,['rev-parse','HEAD']);
  fs.writeFileSync(path.join(repo,'View.tsx'),'const dirtyText = 42');
  const [a,b]=await Promise.all([source.index(repo,baseSha),source.index(repo,baseSha)]);
  assert.equal(a,b);
  const task={id:'view',paths:['View.tsx'],readPaths:['extra.ts'],dependsOn:['other']};
  const draft={baseSha,tasks:[{id:'other',paths:['next.ts']},task]};
  const cards=await source.prepare(repo,draft);
  assert.deepEqual(cards.view.references.map(x=>x.path),['extra.ts','View.test.ts','store.ts']);
  assert.deepEqual(cards.view.entries[0].symbols,['View:2']);
  assert.deepEqual(cards.view.dependencies,[{id:'other',paths:['next.ts']}]);
  assert.deepEqual(cards.other.missing,['next.ts']);
  assert.doesNotMatch(JSON.stringify(cards),/dirtyText|export function/);
  for(const file of ['private-key.ts','link.ts','../extra.ts']){
    task.readPaths=[file];
    await assert.rejects(source.prepare(repo,draft),/只读引用/);
  }
});

test('risk checks normalize aliases, report duplicates and require same-client recovery evidence',()=>{
  const {coverage,enforce}=require('../delivery/verify/coverage.cjs');
  const click={action:'click',testId:'submit'};
  const state=value=>({action:'text',testId:'state',value});
  const steps=[click,state('offline'),{action:'reload'},state('offline')];
  const check=steps=>coverage([{id:'x',type:'异常',steps}],[{id:'s',risks:['recovery'],cases:['x']}]);
  assert.throws(()=>enforce(check(steps)),/失败恢复/);
  assert.throws(()=>enforce(check([...steps,click,state('offline')])),/失败恢复/);
  assert.throws(()=>enforce(check([...steps,...[click,state('ok')].map(s=>({...s,client:'secondary'}))])),/失败恢复/);
  enforce(check([...steps,click,state('ok')]));
  const report=coverage([{id:'a',steps:[state('ok')]},{id:'b',steps:[{action:'assertText',target:'state',expected:'ok',client:'main'}]}]);
  assert.equal(report.unique,1);
  assert.deepEqual(report.duplicates,[{id:'b',original:'a'}]);
  const implicit=coverage([],[{id:'x',requirement:'保存后重进'}]);
  assert.ok(implicit.groups[0].gaps.length);
  enforce(implicit);
});

test('reference-only revision preserves the approved steps and cannot present empty changes as a proposal',async t=>{
  const {call,plan,db,config}=await setup(t);
  const row={...structuredClone(plan.cases[0]),id:'retry'};
  row.steps.push({action:'value',testId:'mode',value:'all'});
  require('../delivery/verify/assets.cjs').manage(db,config,{action:'save',revision:0,
    suite:{version:'uiforge/page-cases/v1',cases:[row]}});
  const item=await call('create_brief',{input:{note:'Test reentry'}});
  const proposal=await call('answer_brief',{...key(item),reply:{message:'first',plan}});
  const pending=await call('answer_brief',{...key(proposal),reply:{message:'checking',changes:{}}});
  assert.equal(pending.proposed,false);
  await assert.rejects(call('adopt_plan',key(pending)),/完整方案/);
  const link={behavior:plan.behaviors[0].id,owner:row.owner,projectCaseId:row.id,risks:['persistence']};
  const attach=value=>call('answer_brief',{...key(pending),reply:{message:'added',changes:{attachCases:[value]}}});
  await assert.rejects(attach({...link,owner:'unknown'}),/不匹配/);
  await assert.rejects(attach({...link,projectCaseId:plan.cases[0].id}),/已存在/);
  const updated=await attach(link);
  assert.ok(updated.proposed);
  assert.deepEqual(updated.plan.cases.slice(0,-1),plan.cases);
  assert.deepEqual(updated.plan.cases.at(-1).steps,row.steps);
  assert.equal(updated.plan.behaviors[0].cases.at(-1),'retry');
});

test('DSH planner receives full small text attachments, never a path or silently truncated evidence',async t=>{
  const {call,config}=await setup(t);
  config.agents.design={role:'planner',provider:'dsh',readOnly:true};
  const sent=[];
  t.mock.method(require('../delivery/dsh-packet.cjs'),'packet',async text=>{
    sent.push(JSON.parse(text.split('\n').at(-1)));
    return {answer:JSON.stringify({message:'请确认范围'}),model:'deepseek-flash',tokens:{input:123,output:20}};
  });
  async function turn(input){
    const item=await call('create_brief',{input});
    let current=await call('brief_turn',{...key(item),agent:'design'});
    for(let i=0;i<150&&current.busy;i++){
      await new Promise(resolve=>setTimeout(resolve,50));
      current=await call('get_brief',{briefId:item.briefId});
    }
    assert.ok(!current.busy);
    return current;
  }
  const text='a'.repeat(8100)+'END';
  const result=await turn({files:[{name:'brief.txt',text}]});
  assert.ok(!result.error,result.error);
  assert.equal(sent[0].sources[0].preview,text);
  assert.doesNotMatch(JSON.stringify(sent[0]),/"more":/);
  assert.match((await turn({files:[{name:'large.txt',text:'x'.repeat(25000)}]})).error,/小型文本/);
  assert.match((await turn({designs:[{itemId:'card',use:'component'}]})).error,/设计稿/);
  assert.equal(sent.length,1);
});

test('desktop proposal usage is saved exactly once with a versioned reply',async t=>{
  const {call,db,config}=await setup(t);
  const item=await call('create_brief',{input:{note:'验收保存状态'}});
  const args={...key(item),reply:{message:'核对保存后的页面'},usage:{input:1000,output:250,cacheRead:800,model:'desktop-a'}};
  const answer=await call('answer_brief',args);
  assert.equal(answer.messages.at(-1).usage.model,'desktop-a');
  await assert.rejects(call('answer_brief',args));
  db.exec('CREATE TABLE IF NOT EXISTS runs(data TEXT); CREATE TABLE IF NOT EXISTS events(kind TEXT,at TEXT,data TEXT)');
  const report=require('../delivery/project-usage.cjs').projectUsage(db,config);
  assert.equal(report.stages.planner.models['desktop · desktop-a'].total,1250);
  assert.equal(report.total.attempts,1);
});

test('concurrent handoff of the same discussion revision creates one brief, title edits are version locked',async t=>{
 const {call}=await setup(t);
 const input={note:'同一需求',discussion:{id:'test-session',version:3}};
 const [a,b]=await Promise.all([call('create_brief',{input}),call('create_brief',{input})]);
 assert.equal(a.briefId,b.briefId);
 const next=await call('brief_turn',{...key(a),title:'新版'});
 assert.equal(next.title,'新版');
 assert.equal(next.version,2);
 await assert.rejects(call('brief_turn',{...key(b),title:'过期'}),/已更新/);
 await assert.rejects(call('create_brief',{input:{...input,note:'不同资料'}}),/版本冲突/);
 assert.equal((await call('list_briefs')).briefs.length,1);
});
