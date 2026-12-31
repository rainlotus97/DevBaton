const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('two empty installations never share state',t=>{
 const {sandbox}=require('../scripts/product-sandbox.cjs'),a=sandbox(),b=sandbox();
 t.after(a.close);t.after(b.close);
 fs.writeFileSync(a.state+'/user','A');assert.deepEqual(fs.readdirSync(b.state),[]);
 assert.notEqual(a.env.HOME,process.env.HOME);assert.equal(a.env.GITHUB_TOKEN,undefined);
 a.close();assert.ok(fs.existsSync(b.storage));
});
