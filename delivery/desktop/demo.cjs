// Bundle only the checked-in fixture. Never serve arbitrary reports or project
// artifacts as executable HTML on the desktop service's origin.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = path.join(__dirname, '../examples/theme');
const read = file => fs.readFileSync(path.join(root, file));
let cached;

function fixture() {
  const {before, ...record} = JSON.parse(read('report.json'));
  // Normalize Git's Windows checkout line endings before checking the recorded hash.
  const html = Buffer.from(read('theme.html').toString().replace(/\r\n/g, '\n'));
  if (createHash('sha256').update(html).digest('hex') !== record.sha256)
    throw Error('Theme sample differs from its recorded browser checks');
  return {html,record,before};
}
function demo() {
  if (cached) return cached;
  const {html,record,before}=fixture();
  const payload = {record, before, html:html.toString('base64')};
  for (const [key,file] of Object.entries({source:'source', rejected:'v1', dark:'dark', mobile:'mobile', mobileV2:'mobile-v2'}))
    payload[key] = read(file+'.png').toString('base64');
  cached = read('replay.html').toString().replace('/*DATA*/', () => JSON.stringify(payload).replaceAll('<','\\u003c'));
  return cached;
}
module.exports = {demo,fixture};
