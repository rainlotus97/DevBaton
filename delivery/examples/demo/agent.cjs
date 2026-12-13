const fs = require('node:fs');

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', () => {
  if (process.argv[2] === 'qa') return console.log(JSON.stringify({ status: 'PASS', summary: '演练检查：机器证据已生成' }));
  if (process.argv[2] === 'review') return console.log(JSON.stringify({ status: 'PASS', findings: [
    { severity: 'note', summary: '演练评审使用受控适配器，候选的浏览器与接口用例实际运行。' }
  ] }));
  const card = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
  if (card.task.id === 'guide' && card.task.paths.includes('usage.md')) {
    fs.writeFileSync('usage.md', '# 告警设置\n\n选择告警模式，点击保存。重新打开页面后，检查当前模式与选择一致。\n');
    return console.log(JSON.stringify({ result: '已补充用户操作指引。' }));
  }
  const resume = process.argv.indexOf('--resume');
  const revisionRequired = card.behaviors?.some(behavior => behavior.id === 'reject-stale-save')
    ?? JSON.parse(fs.readFileSync('delivery-options.json', 'utf8')).sendRevision;
  const repair = card.failure?.status === 'FAIL';
  fs.writeFileSync('delivery-options.json', JSON.stringify({
    sendRevision: revisionRequired,
    checkRevision: revisionRequired && repair,
    deliveryNote: card.failure?.source === 'human' ? '根据用户反馈复验' : revisionRequired ? (repair ? '拒绝旧版本写入' : '页面发送版本') : '保存流程已确认'
  }, null, 2) + '\n');
  console.log(JSON.stringify({
    session_id: resume === -1 ? require('node:crypto').randomUUID() : process.argv[resume + 1],
    result: repair ? '已补服务端版本检查，返回 409 并保留用户选择。' : '已提交首轮实现。'
  }));
});
