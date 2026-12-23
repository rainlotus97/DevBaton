const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const test=require('node:test'),assert=require('node:assert/strict');
const {reference}=require('../delivery/core/references.cjs');
const {hash}=require('../delivery/protocol.cjs');

test('references are explicitly pinned to project, model and hash, with no scripts or dispatch',async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bridge-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const file=path.join(home,'SKILL.md'),config={repo:home,project:'board'};
  fs.mkdirSync(path.join(home,'.devbaton'));
  fs.writeFileSync(file,'## 文本约定');
  const write=props=>fs.writeFileSync(path.join(home,'.devbaton','references.json'),JSON.stringify({version:1,entries:[
    {...config,name:'style',allowSendTo:'deepseek/deepseek-flash',...props}]}));
  const read=(project=config)=>reference(project,{provider:'deepseek',model:'deepseek-flash'},'/ref style 查看约定',undefined,home);
  write({kind:'skill',file,sha256:hash(fs.readFileSync(file))});
  assert.equal((await read()).text,'## 文本约定');
  await assert.rejects(read({...config,project:'other'}));
  fs.writeFileSync(file,'changed');
  await assert.rejects(read(),/变化/);
  let calls=0,readOnlyHint=true;
  const server=http.createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const {id,method,params}=JSON.parse(body);
    if(!id){res.writeHead(202);res.end();return}
    const result=method==='initialize'?{protocolVersion:'2025-06-18',serverInfo:{name:'example'}}:
      method==='tools/list'?{tools:[{name:'summary',annotations:{readOnlyHint,destructiveHint:false},inputSchema:{type:'object'}}]}:
      {content:[{type:'text',text:'ok'}]};
    if(method==='tools/call'){calls++;assert.deepEqual(params,{name:'summary',arguments:{}})}
    res.end(JSON.stringify({jsonrpc:'2.0',id,result}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const mcp={kind:'mcp',readOnly:true,url:'http://127.0.0.1:'+server.address().port+'/mcp',tool:'summary',server:'example'};
  write(mcp);
  assert.equal((await read()).text,'ok');
  readOnlyHint=false;
  await assert.rejects(read(),/只读/);
  write({...mcp,url:'http://127.0.0.1:47653/mcp'});
  await assert.rejects(read(),/递归/);
  assert.equal(calls,1);
});
