// Headless-only driver. It shares no state, tools or directory with the Web profile.
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
export const inject=['agents','agentDefaultModel','tools','sessions'];
export function apply(ctx){
  const exit=ctx.get('appExit');
  let stage='init';
  async function run(){
    await ctx.get('loader')?.await();
    const resolve=createRequire(process.env.BATON_DSH_ENTRY);
    const sdk=name=>import(pathToFileURL(resolve.resolve('@deepseek-ai/dsh-'+name)).href);
    stage="sdk";
    const {createUserMessage}=await sdk('llm');
    const {installModelSelection}=await sdk('agent');
    stage="select";
    const current={...ctx.agentDefaultModel.currentSelection(),reasoningEffort:'off'};
    if(current.model!=='deepseek-flash')throw Error('MODEL');
    stage='create';
    const {agent}=await ctx.agents.create({sessionId:'baton-'+randomUUID(),meta:{cwd:process.cwd()},
      agentOptions:{provider:current.provider,model:current.model,reasoningEffort:current.reasoningEffort},
      setup:scope=>{installModelSelection(scope,{current,assembled:undefined})}});
    await agent.whenIdle();
    stage="toolcheck";
    if(ctx.tools.schemas(agent).length)throw Error('TOOLS');
    const from=agent.session.seq;
    stage="read";
    const text=readFileSync('input.txt','utf8');
    stage="follow";
    writeFileSync('stage','model');
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));
    await agent.whenIdle();
    stage="summary";
    writeFileSync('stage',stage);
    let message,reason,u,turns=0;
    for(let i=from;i<agent.session.seq;i++){
      const event=agent.session.eventAt(i);
      if(event?.type==='assistant/message'){message=event.data.message;u=event.data.usage;turns++}
      if(event?.type==='turn/end'){reason=event.data.reason.kind;if(reason==='error')stage='model_error'}
    }
    if(turns!==1||reason!=='completed'||!message)throw Error('INCOMPLETE');
    const answer=message.content.filter(b=>b.type==='text').map(b=>b.text).join('').trim();

    const tokens=u&&Number.isSafeInteger(u.inputTokens)&&Number.isSafeInteger(u.outputTokens)?
      {input:u.inputTokens+(u.cacheReadTokens||0)+(u.cacheWriteTokens||0),output:u.outputTokens,
       cacheRead:u.cacheReadTokens||0,cacheWrite:u.cacheWriteTokens||0}:undefined;
    process.stdout.write('BATON_RESULT '+JSON.stringify({answer,model:current.model,tokens})+'\n');
    exit(0);
  }
  run().catch(e=>{
    process.stdout.write('BATON_ERROR '+(['TOOLS','INCOMPLETE'].includes(e.message)?e.message:'PROFILE_'+stage)+'\n');
    exit(1);
  });
}
