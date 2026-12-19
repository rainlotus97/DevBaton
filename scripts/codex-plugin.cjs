#!/usr/bin/env node
'use strict';
// Keep installation in the same Codex profile as the invoking desktop session.
// The shared service, other marketplaces and existing MCP settings stay intact.
const path=require('node:path');
const root=path.resolve(__dirname,'../extensions/codex');
function codex(...args){
  const r=require('cross-spawn').sync('codex',['plugin',...args,'--json'],{encoding:'utf8',windowsHide:true,timeout:30000});
  if(r.error||r.status!==0)throw r.error||Error(r.stderr||'请检查 Codex 插件支持和本机权限');
  return JSON.parse(r.stdout);
}
const market=codex('marketplace','add',root);
if(market.marketplaceName!=='devbaton-local'||require('node:fs').realpathSync(market.installedRoot)!==require('node:fs').realpathSync(root))
  throw Error('本机已有同名来源，请先核对 DevBaton 安装目录');
const plugin=codex('add','devbaton@devbaton-local');
const {installed}=codex('list','-m',market.marketplaceName);
if(!installed.some(p=>p.pluginId===plugin.pluginId&&p.enabled))throw Error('请在 Codex 设置中启用 DevBaton');
console.log('DevBaton '+plugin.version+' 已启用。在项目会话中提及 DevBaton 并说「打开工作台」。旧会话如未刷新插件，请新建会话。');
