const { isRecord, requireThat } = require('./protocol.cjs');

const {defaults:efforts,cli,services}=require('./core/executors.json');
const providers=Object.freeze(Object.keys(cli));

function defaultRoles() {
  return Object.fromEntries(Object.entries(efforts).map(([role, effort]) =>
    [role, { provider: 'codex', model: '', effort }]));
}

function validateChoice(row, role, primary=false) {
  const keys = primary ? ['provider','model','effort','fallbacks','binding'] : ['provider','model','effort'];
  if(primary&&row?.provider==='pi')keys.push(role==='developer'?'multiFile':'readOnly');
  requireThat(isRecord(row) && Object.keys(row).every(k => keys.includes(k)),
    role + ' 需要独立的执行器、模型和推理强度设置');
  if(primary&&['developer','qa','review'].includes(role)&&row.provider==='pi'){
    requireThat(typeof row.model==='string'&&Object.hasOwn(services,row.model.split('/')[0])&&/^[a-z]+\/[a-zA-Z0-9][\w.-]{0,127}$/.test(row.model)&&
      !row.fallbacks&&row.effort==='medium','请使用已选的 Pi 模型，独立开发不自动切换服务');
    requireThat(role==='developer'?row.multiFile===undefined||row.multiFile===true:row.readOnly===true,'Pi 角色权限不匹配');
    return {provider:'pi',model:row.model,effort:'medium',...(row.multiFile&&{multiFile:true}),...(row.readOnly&&{readOnly:true})};
  }
  requireThat(providers.includes(row.provider), role + ' 不支持此执行器');
  const levels = cli[row.provider].efforts;
  requireThat(levels.includes(row.effort), role + ' 推理强度无效');
  requireThat(typeof row.model === 'string' && (!row.model.trim() || /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,127}$/.test(row.model.trim())),
    role + ' 模型名无效，请输入模型标识或留空');
  const model = row.model.trim();
  if(row.provider==='dsh')requireThat(!model||model==='deepseek-flash','DSH 当前仅验证了 deepseek-flash');
  // Some AGY catalogues expose a distinct identifier for each effort.
  const pinned = row.provider === 'agy-cli' && /-(low|medium|high)$/i.exec(model);
  return {provider:row.provider,model,effort:pinned ? pinned[1].toLowerCase() : row.effort};
}

function validateRoles(roles) {
  requireThat(isRecord(roles) && Object.keys(roles).every(key => Object.hasOwn(efforts, key)), '请检查角色配置');
  const result = {};
  for (const role of Object.keys(efforts)) {
    const row=roles[role], primary=validateChoice(row,role,true);
    if(row.binding!==undefined){
      requireThat(row.binding==='cli','无效的 CLI 绑定');
      primary.binding='cli';
    }
    if(row.fallbacks!==undefined){
      requireThat(Array.isArray(row.fallbacks) && row.fallbacks.length<=12,'每个角色最多 12 个备用模型');
      const key=entry=>entry.provider+':'+entry.model.toLowerCase();
      const seen=new Set([key(primary)]);
      primary.fallbacks=row.fallbacks.map(choice=>{
        const item=validateChoice(choice,role);
        requireThat(item.model,'请填写备用模型名称');
        requireThat(!seen.has(key(item)),'备用模型重复');
        seen.add(key(item));
        return item;
      });
    }
    result[role]=primary;
  }
  return result;
}

// Reject disabled providers even when a profile uses an absolute CLI path,
// a Windows command shim, or an interpreter with a packaged CLI entry.
function assertAllowedAgent(spec) {
  if(spec.provider==='dsh')requireThat(!spec.command&&!spec.args&&!spec.resumeArgs&&(!spec.model||spec.model==='deepseek-flash'),'DSH 只允许隔离执行');
  if (spec.provider === 'agy-cli') {
    requireThat(!('command' in spec || 'args' in spec || 'resumeArgs' in spec),
      '官方 AGY 执行器不接受自定义命令或参数');
    validateChoice({provider:'agy-cli',model:spec.model ?? '',effort:spec.effort ?? 'medium'}, 'developer');
  }
  for (const token of [spec.provider, spec.command, ...(spec.args || []), ...(spec.resumeArgs || [])]) {
    if (typeof token !== 'string') continue;
    const name = token.trim().replace(/^["']|["']$/g,'').split(/[\\/]/).pop();
    requireThat(!/^(?:agy|antigravity)(?:\.(?:cmd|exe|bat|ps1|sh|[mc]?js))?$/i.test(name),
      '已禁用 Antigravity 自定义代理命令，请选用官方 AGY CLI');
  }
}

function resolveAgent(spec, role, roles) {
  assertAllowedAgent(spec);
  requireThat(Object.hasOwn(efforts, role) || role === 'test-dev', '未知的 Agent 角色');
  if (roles === undefined || (!providers.includes(spec.provider) && roles[role]?.binding !== 'cli' && (role !== 'test-dev' || roles.developer?.binding !== 'cli'))) return spec;
  const effectiveRole = Object.hasOwn(efforts, role) ? role : 'developer';
  const { provider, model, effort, multiFile } = validateRoles(roles)[effectiveRole];
  if(provider==='dsh')return {provider,model:'deepseek-flash',role:spec.role,readOnly:spec.readOnly};
  if(provider==='pi')return role==='test-dev'?spec:{provider,model,role:spec.role,readOnly:role==='developer'?spec.readOnly:true,...(multiFile&&{multiFile:true})};
  // Never run provider-specific flags or a custom executable as another CLI.
  const result = { ...spec, provider };
  // An empty role model means CLI default even when the named profile was pinned.
  delete result.model;
  if (provider !== spec.provider) {
    delete result.effort;
    delete result.command;
    delete result.resumeArgs;
    delete result.args;
  }
  if (provider === 'agy-cli') {
    return { ...result, model, effort };
  }
  const args = result.args || [];
  requireThat(!args.some(arg => /^(?:--model|--effort|-m)(?:=|$)|^model(?:_reasoning_effort)?\s*=/.test(arg)),
    role + ' 的启动参数与模型设置冲突，请移除固定模型和推理强度参数');
  result.args = [...args, ...(model ? ['--model', model] : []),
    ...(provider === 'codex' ? ['-c', 'model_reasoning_effort="' + effort + '"'] : ['--effort', effort])];
  if (provider === 'codex' && role === 'planner' && !result.args.includes('--skip-git-repo-check'))
    result.args.push('--skip-git-repo-check');
  return result;
}

// Offline recognition only. Error samples can include prompts and private data.
// Return stable categories and curated messages, never the raw provider text.
const errors = [
  ['CLI_NOT_FOUND', false, /\benoent\b|command not found|找不到可执行文件/, '找不到执行器，请检查 CLI 安装和路径。'],
  ['CONTEXT_LIMIT', false, /context (?:length|window)|prompt (?:is )?too long|input (?:is )?too long|maximum context|上下文.{0,10}(?:超|限制)/, '上下文超限，请缩减输入或使用精简交接。'],
  ['QUOTA', false, /insufficient (?:quota|balance|credits)|quota (?:exceeded|exhausted)|usage limit|hit your limit|credit balance|billing hard limit|\b402\b|余额不足|额度(?:不足|耗尽)/, '模型额度不足，请等待恢复或更换执行器。'],
  ['RATE_LIMIT', true, /rate limit|too many requests|resource exhausted|\b429\b|请求过于频繁|限流/, '请求频率受限，请稍后重试。'],
  ['AUTH', false, /authentication|unauthenticated|unauthorized|invalid (?:api key|token)|not logged in|(?:please )?log ?in required|\b401\b|未登录|认证失败/, '执行器未通过认证，请检查登录状态。'],
  ['PERMISSION', false, /\b403\b|permission denied|forbidden|access denied|无权限/, '执行器没有访问权限，请检查账号和模型权限。'],
  ['MODEL_UNAVAILABLE', false, /model not found|unknown model|unsupported model|model.{0,80}(?:not supported|does not exist)|模型不存在/, '模型不可用，请检查名称和支持范围。'],
  ['TIMEOUT', true, /timed? out|timeout|etimedout|deadline exceeded|请求超时/, '执行超时，请检查连接和超时设置。'],
  ['INVALID_REQUEST', false, /invalid request|invalid parameter|invalid format|\b(?:400|422)\b|请求格式错误/, '模型请求参数不受支持，请检查模型名称和推理强度。'],
  ['NETWORK', true, /econn(?:reset|refused)|enotfound|network error|fetch failed|connection (?:failed|reset)|网络错误/, '网络连接失败，请检查网络后重试。'],
  ['SERVICE_BUSY', true, /\b(?:500|502|503|504|529)\b|overloaded|server busy|service unavailable|服务繁忙|服务器繁忙/, '模型服务暂时不可用，请稍后重试。']
];

function classifyModelError(input) {
  // A numeric token count or request ID is not an HTTP status code.
  function diagnostic(value) {
    if (value instanceof Error) return [value.code, value.message].join(' ');
    if (!isRecord(value)) return typeof value === 'string' || typeof value === 'number' ? value : '';
    return ['error','type','subtype','code','status','statusCode','message','result','response']
      .map(key => diagnostic(value[key])).join(' ');
  }
  const raw = diagnostic(input);
  const text = String(raw).slice(-16384).toLowerCase().replace(/[_-]+/g, ' ');
  const [code,retryable,,message] = errors.find(([, ,pattern]) => pattern.test(text)) ||
    ['AGENT_EXIT', false, null, '执行器未成功返回，请检查模型及 CLI 配置。'];
  return { code, retryable, message };
}

function modelUnavailable(code) {
  return ['AUTH','PERMISSION','MODEL_UNAVAILABLE','CLI_NOT_FOUND','QUOTA','RATE_LIMIT','NETWORK','TIMEOUT','SERVICE_BUSY'].includes(code);
}

module.exports = { modelUnavailable, defaultRoles, validateRoles, resolveAgent, classifyModelError, assertAllowedAgent, providers };
