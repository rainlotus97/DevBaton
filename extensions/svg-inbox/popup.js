'use strict';

const $ = id => document.getElementById(id);
const endpoint = 'http://127.0.0.1:47653/inbox/';
const storageKey = 'inbox.lastTarget';
const rulesKey = 'inbox.mappings';
const removedKey = 'inbox.removed';
const NEW = ':new';
const mac = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform);
const pasteKeys = mac ? '⌘ V' : 'Ctrl + V';
$('submit-keys').textContent = mac ? '⌘ ↵' : 'Ctrl ↵';
$('svg').placeholder = '在 Figma 或 MasterGo 中复制为 SVG，\n按 ' + pasteKeys + ' 粘贴到这里。';

let remembered;
try { remembered = JSON.parse(localStorage.getItem(storageKey)); } catch { /* optional preference */ }
let target, picture, previewUrl, busy = false, catalog = [], pendingSource;
let pageSource, rules = [];
try {
  if (location.hash) pageSource = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  rules = JSON.parse(localStorage.getItem(rulesKey) || '[]');
  if (!Array.isArray(rules)) rules = [];
} catch { rules = []; }
const currentRule = () => InboxSource.match(pageSource?.prefix, rules);
const identity = ({ id, label, binding, platform }) => ({ id, label, binding, platform });
const same = (a, b) => !!a && !!b && a.id === b.id && a.binding === b.binding &&
  a.label === b.label && a.platform === b.platform;
const find = id => catalog.find(p => p.id === id);
function saveRules(next) {
  localStorage.setItem(rulesKey, JSON.stringify(next));
  rules = next;
}
function ask(title, text, action, danger = false) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-body').textContent = text;
  $('accept-confirm').textContent = action;
  $('accept-confirm').classList.toggle('danger', danger);
  $('accept-confirm').onclick = () => dialog.close('yes');
  $('cancel-confirm').onclick = () => dialog.close('no');
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'yes');
  });
}
async function bind(prefix, project, oldKey, collection) {
  const old = rules.find(r => r.prefix === prefix);
  if (old && !same(old, project) && !await ask('更换页面关联？',
    '此地址已关联「' + old.label + '」。之后将自动选择「' + project.label + '」。', '更换关联')) return false;
  saveRules([...rules.filter(r => r.prefix !== prefix && r.prefix !== oldKey),
    { prefix, ...identity(project), collection: collection || (same(old, project) ? old.collection : undefined) }]);
  return true;
}
const project = $('project'), group = $('collection'), nameField = $('name'), source = $('svg');
const describe = p => p.profile === 'inbox' ? p.label + ' · ' + p.id :
  p.id + ' · ' + ({ web: 'Web', arkui: 'ArkUI' }[p.platform] || p.platform) + ' · ' + p.label;
function message(node, text = '') {
  node.textContent = text;
  node.hidden = !text;
}
function status(text, online = false) {
  $('connection').textContent = text;
  $('connection').classList.toggle('online', online);
}
function update() {
  const fresh = project.value === NEW;
  const ready = fresh ? $('new-label').value.trim() : target?.online && project.value === target.id;
  $('send').disabled = busy || !ready || pendingSource || !picture || !group.value.trim() || !nameField.value.trim();
  if (!busy) $('send').firstElementChild.textContent = fresh ? '创建项目并发送' : '发送到收集组';
}
function lock(value) {
  busy = value;
  $('editor').inert = value;
  $('manager').inert = value;
  $('send').firstElementChild.textContent = value ? '正在核对…' : '发送到收集组';
  update();
}
async function request(route, payload) {
  const options = {
    headers: { 'X-UIForge-Inbox': '1' }, credentials: 'omit', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(payload ? 65000 : 4500)
  };
  if (payload) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(endpoint + route, options);
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || '本机收集服务返回异常，请重试。');
  return result;
}
async function projects() {
  const result = await request('projects');
  if (!Array.isArray(result.projects)) throw new Error('请检查本机收集服务版本。');
  return result.projects.filter(p=>!p.example);
}
function projectOptions(select, first, extra = []) {
  select.replaceChildren(new Option(first, ''), ...extra,
    ...catalog.map(p => {
      const option = new Option((p.online ? '' : '离线 · ') + describe(p), p.id);
      option.dataset.title = (p.online ? '' : '离线 · ') + p.label;
      option.dataset.detail = p.id + ' · ' + (p.profile === 'inbox' ? '设计项目' : p.platform === 'arkui' ? 'ArkUI' : 'Web');
      return option;
    }));
}
const newOption = () => new Option('＋ 新建设计项目', NEW);
function selectTarget(id, preserve = false) {
  const p = find(id), rule = currentRule();
  const fresh = id === NEW;
  project.value = id || '';
  $('new-label').hidden = !fresh;
  if (fresh && !preserve) $('new-label').value = pageSource?.label || '';
  if (!preserve) {
    group.value = same(p, rule) && rule.collection || same(p, remembered) && remembered.collection ||
      (fresh || p?.profile === 'inbox' ? '未分组' : '');
  }
  target = p;
  $('remember-row').hidden = !pageSource?.prefix || !id;
  $('remember').checked = !!pageSource?.prefix && (same(p, rule) || (!rule && pageSource.stable));
  $('remember-text').textContent = same(p, rule) ? '已匹配此页面 · 自动选择项目' :
    '下次在此页面自动选择' + (pageSource?.stable ? '（按文件编号）' : '');
  message($('target-note'), p && !p.online ? '目标项目离线，请启动项目后刷新。' : '');
  update();
}
function renderProjects(previous, initial) {
  projectOptions(project, '选择目标项目', [newOption()]);
  project.disabled = false;
  const rule = currentRule();
  if (!initial && (same(find(previous?.id), previous) || previous === NEW)) {
    const checked = $('remember').checked;
    selectTarget(previous === NEW ? NEW : previous.id, true);
    $('remember').checked = checked;
    return;
  }
  if (!initial && previous) {
    selectTarget('');
    message($('target-note'), '原项目已变化，请重新选择。');
    return;
  }
  // A clipboard capture without a page has no reliable project identity.
  const expected = rule;
  const matched = same(find(expected?.id), expected);
  const suggest = !expected && pageSource?.stable;
  selectTarget(matched ? expected.id : suggest ? NEW : '');
  if (expected && !matched) message($('target-note'), '原目标「' + expected.label + ' · ' + expected.id + '」已变更，请重新选择。');
}
async function refresh(initial = false) {
  if (busy) return;
  const previous = project.value === NEW ? NEW : target;
  const page = pageSource;
  $('origin').textContent = page?.site ? [page.site, page.label].filter(Boolean).join(' · ') : '未识别到设计文件，请核对目标项目';
  $('origin').title = page?.prefix || '';
  $('reload').disabled = project.disabled = $('manage').disabled = true;
  busy = true;
  update();
  status('连接本机…');
  try {
    catalog = await projects();
    if (picture) message($('issue'));
    renderProjects(previous, initial);
    status('已连接', true);
    $('manage').disabled = false;
  } catch {
    project.replaceChildren(new Option('本机服务未连接', ''));
    message($('target-note'), '请运行 npm run desktop，确认本机 47653 端口可用后刷新。');
    status('未连接');
  } finally {
    $('reload').disabled = busy = false;
    update();
  }
}
project.onchange = () => selectTarget(project.value);
$('new-label').oninput = update;
function clearImage() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = picture = undefined;
  $('image').removeAttribute('src');
  $('preview').hidden = $('clear').hidden = true;
  source.hidden = $('paste').hidden = false;
  source.value = '';
  message($('issue'));
  update();
}
function readImage() {
  const svg = source.value.trim();
  clearImage();
  if (!svg) return;
  const size = new TextEncoder().encode(svg).byteLength;
  if (size > 16 * 1024 * 1024) return message($('issue'), '超过 16 MiB。请拆分画板或减少内嵌图片。');
  if (!svg.startsWith('<') || /<!ENTITY\s/i.test(svg)) {
    return message($('issue'), '请在设计工具中选择「复制为 SVG」，然后重新粘贴。');
  }
  // Keep untrusted markup out of the popup DOM. SVG in an img cannot run scripts.
  const xml = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = xml.documentElement;
  if (root.localName !== 'svg' || xml.querySelector('parsererror')) {
    return message($('issue'), '没有读到完整 SVG。请重新复制，或检查源文件。');
  }
  picture = svg;
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/);
  const width = root.getAttribute('width') || box?.[2];
  const height = root.getAttribute('height') || box?.[3];
  const dimension = width && height ? (width + ' × ' + height).slice(0, 50) : 'SVG';
  $('metadata').textContent = dimension + ' · ' + (size / 1024).toFixed(1) + ' KiB';
  if (!nameField.value.trim()) nameField.value = (root.querySelector('title')?.textContent || root.id || '').trim().slice(0, 100);
  if (!nameField.value) nameField.value = '画板 · ' + dimension;
  previewUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  $('image').src = previewUrl;
  $('preview').hidden = $('clear').hidden = false;
  source.hidden = $('paste').hidden = true;
  update();
  if (project.value === NEW && !$('new-label').value.trim()) $('new-label').focus();
  else if (!target?.online && project.value !== NEW) project.focus();
  else if (!group.value.trim()) group.focus();
  else if (!nameField.value.trim()) nameField.focus();
  else $('send').focus();
}

function receipt(item, p) {
  clearImage();
  nameField.value = '';
  $('editor').hidden = true;
  $('receipt').hidden = false;
  $('result').textContent = item.duplicate ? '已收集过，沿用原编号' : '已送达收集组';
  $('saved-name').textContent = item.name;
  $('saved-project').textContent = describe(p);
  $('saved-group').textContent = item.collection;
  $('code').textContent = item.id;
  const destination = p.profile === 'inbox' ? '先向我确认目标工作流 targetProjectId。' : '';
  const single = '用 DevBaton 在项目 ' + p.id + ' 里引用 ' + item.id + ' 继续规划。' + destination;
  const groupRef = JSON.stringify({projectId:p.id,collection:item.collection});
  $('copy').onclick = () => copyReference('copy',single);
  $('copy-group').onclick = () => copyReference('copy-group','用 DevBaton 引用整个收集组 ' + groupRef + '，列出设计稿，结合本次需求规划，暂不开工。' + destination);
  $('phrase').hidden = true;
  resetCopy();
  $('result').focus();
}
async function manageProject(action, p, label) {
  const result = await request('project', { action, projectId: p?.id, binding: p?.binding, label });
  if (action === 'remove') {
    if (!result.removed) throw new Error('删除未确认，请刷新项目列表。');
    catalog = catalog.filter(row => row.id !== p.id);
    return;
  }
  const saved = result.project;
  if (!saved?.id || saved.profile !== 'inbox' || !saved.binding) throw new Error('项目回执异常，请刷新项目列表。');
  catalog = [...catalog.filter(row => row.id !== saved.id), saved];
  return saved;
}
async function send() {
  if (busy || $('send').disabled || $('editor').hidden || pendingSource) return;
  const fresh = project.value === NEW;
  const collection = group.value.trim();
  const link = $('remember').checked && pageSource?.prefix;
  const rule = currentRule();
  let p = target;
  lock(true);
  message($('issue'));
  try {
    if (fresh) {
      $('send').firstElementChild.textContent = '正在创建项目…';
      p = await manageProject('create', null, $('new-label').value.trim());
      // Retain the new project even if the SVG fails. Retry must not create another project.
      projectOptions(project, '选择目标项目', [newOption()]);
      selectTarget(p.id, true);
      $('remember').checked = !!link;
    }
    const live = (await projects()).find(row => row.id === p.id);
    if (!live?.online || !same(live, p)) {
      project.replaceChildren(new Option('请刷新项目列表', ''));
      status('目标已变更');
      throw new Error('原项目已离线或变更，未发送。请刷新并重新确认目标。');
    }
    $('send').firstElementChild.textContent = '正在发送…';
    const saved = await request('svg', { projectId: p.id, binding: p.binding, collection, name: nameField.value.trim(), svg: picture });
    if (!/^S-[a-f0-9]{10}$/i.test(saved.id) || !saved.name || !saved.collection) throw new Error('未收到完整回执，请核对收集组。');
    remembered = { ...identity(p), collection: saved.collection };
    group.value = saved.collection;
    receipt(saved, p);
    try {
      localStorage.setItem(storageKey, JSON.stringify(remembered));
      if (link) await bind(same(rule, p) ? rule.prefix : pageSource.prefix, p, undefined, saved.collection);
      else if (same(rule, p)) saveRules(rules.filter(r => r !== rule));
    } catch { $('result').textContent += ' · 未能保存关联'; }
  } catch (error) {
    if (error instanceof TypeError || error.name === 'TimeoutError') {
      status('请重新连接');
      message($('issue'), '本机服务未响应，请刷新连接并核对收集组后重试。');
    } else message($('issue'), error.message);
  } finally { lock(false); }
}

$('again').onclick = () => {
  $('editor').hidden = false;
  $('receipt').hidden = true;
  source.focus();
  void refresh();
};
function resetCopy() {
  $('copy').textContent = '仅复制这张';
  $('copy-group').textContent = '复制整组给 Agent';
}
async function copyReference(button,text) {
  resetCopy();
  $('phrase').hidden = true;
  $('phrase').value = text;
  try {
    await navigator.clipboard.writeText($('phrase').value);
    $(button).textContent = '已复制';
  } catch {
    $('phrase').hidden = false;
    $('phrase').select();
  }
};
$('paste').onclick = async () => {
  const page = pageSource;
  try {
    const text = await navigator.clipboard.readText();
    if (page !== pageSource || pendingSource || picture || $('editor').hidden) return;
    source.value = text;
    readImage();
    if (!text.trim()) message($('issue'), '剪贴板里没有可粘贴的 SVG 文本。');
  } catch {
    source.focus();
    message($('issue'), '请直接按 ' + pasteKeys + ' 粘贴 SVG。');
  }
};
$('clear').onclick = () => { clearImage(); nameField.value = ''; source.focus(); };
$('reload').onclick = () => refresh();
$('send').onclick = send;
source.oninput = readImage;
source.onpaste = event => {
  const svg = event.clipboardData?.getData('image/svg+xml');
  if (!svg) return;
  event.preventDefault();
  source.value = svg;
  readImage();
};
group.oninput = nameField.oninput = update;
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && !event.repeat) {
    event.preventDefault();
    void send();
  }
});

const editProject = $('edit-project'), label = $('edit-label'), mapping = $('mapping'), mapTarget = $('map-target');
let removed, rematch, chosenProject;
try { removed = JSON.parse(localStorage.getItem(removedKey)); } catch { /* no previous deletion */ }
function feedback(text, error = false) {
  $('feedback').classList.toggle('error', error);
  $('feedback').textContent = text;
}
function editForm() {
  const p = find(editProject.value);
  const workflow = p && p.profile !== 'inbox';
  $('workflow-note').hidden = !workflow;
  $('project-actions').hidden = label.hidden = !!workflow;
  $('delete-project').hidden = !p;
  label.value = p?.label || '';
  $('save-project').textContent = p ? '保存名称' : '创建设计项目';
}
function mapForm() {
  const rule = rules.find(row => row.prefix === mapping.value);
  $('prefix').value = rule?.prefix || pageSource?.prefix || '';
  $('delete-rule').hidden = !rule;
  mapTarget.value = rule ? (same(rule, find(rule.id)) ? rule.id : '') : editProject.value;
  if (rule && !mapTarget.value) feedback('原项目已变化，请重新指定关联或解除。', true);
}
function managerForm(id, key) {
  $('undo-remove').hidden = !removed;
  if (removed) $('undo-remove').textContent = '撤销删除「' + removed.label + '」';
  projectOptions(editProject, '＋ 新建设计项目');
  editProject.value = find(id)?.id || '';
  editForm();
  projectOptions(mapTarget, '选择关联的项目');
  mapping.replaceChildren(new Option('＋ 添加网页关联', ''),
    ...rules.map(row => {
      const option = new Option(row.label + ' · ' + row.prefix, row.prefix);
      option.dataset.title = row.label;
      option.dataset.detail = row.prefix;
      return option;
    }));
  mapping.value = key || '';
  mapForm();
}
$('manage').onclick = () => {
  rematch = false;
  chosenProject = undefined;
  $('manager').hidden = false;
  $('editor').hidden = true;
  feedback('');
  managerForm(target?.id, currentRule()?.prefix);
};
$('back').onclick = () => {
  $('manager').hidden = true;
  $('editor').hidden = false;
  if (!rematch && chosenProject) {
    projectOptions(project, '选择目标项目', [newOption()]);
    selectTarget(chosenProject);
  }
  void refresh(rematch);
};
editProject.onchange = () => {
  editForm();
  if (!mapping.value) mapTarget.value = editProject.value;
};
mapping.onchange = () => { feedback(''); mapForm(); };
async function changeProject(action) {
  const p = action === 'restore' ? removed : find(editProject.value), text = label.value.trim();
  if (busy || (p && p.profile !== 'inbox')) return;
  if (['create', 'rename'].includes(action) && !text) return feedback('请填写项目名称。', true);
  if (action === 'remove' && (!p || !await ask('删除设计项目？',
    '「' + p.label + '」将从项目列表移除，同时解除所有网页关联。可撤销最近一次删除。', '删除项目', true))) return;
  lock(true);
  try {
    const saved = await manageProject(action, p, ['create', 'rename'].includes(action) ? text : undefined);
    if (action === 'create') chosenProject = saved.id;
    if (action === 'remove') {
      removed = p;
      localStorage.setItem(removedKey, JSON.stringify(p));
      if (chosenProject === p.id) chosenProject = undefined;
    } else if (action === 'restore') {
      removed = undefined;
      localStorage.removeItem(removedKey);
    }
    if (same(p, target)) rematch = true;
    if (p) {
      saveRules(rules.flatMap(row => !same(p, row) ? [row] : saved ? [{ ...row, ...identity(saved) }] : []));
      if (same(p, remembered)) {
        remembered = saved && { ...identity(saved), collection: remembered.collection };
        if (remembered) localStorage.setItem(storageKey, JSON.stringify(remembered));
        else localStorage.removeItem(storageKey);
      }
    }
    managerForm(saved?.id, currentRule()?.prefix);
    feedback(action === 'restore' ? '已恢复项目。请按需重新关联页面。' :
      saved ? '已保存「' + saved.label + '」。' : '已删除项目并解除关联。');
  } catch (err) { feedback(err.message, true); }
  finally { lock(false); }
}
$('save-project').onclick = () => changeProject(editProject.value ? 'rename' : 'create');
$('delete-project').onclick = () => changeProject('remove');
$('undo-remove').onclick = () => changeProject('restore');
$('save-rule').onclick = async () => {
  try {
    const prefix = InboxSource.validPrefix($('prefix').value);
    const p = find(mapTarget.value);
    if (!p?.online) throw new Error('请选择在线项目。');
    if (!await bind(prefix, p, mapping.value)) return;
    rematch = true;
    managerForm(p.id, prefix);
    feedback('已保存关联，返回后会按当前页面重新匹配。');
  } catch (err) { feedback(err.message, true); }
};
$('delete-rule').onclick = async () => {
  if (!mapping.value || !await ask('解除网页关联？', '解除后仍会保留项目和已收集的设计稿。', '解除关联', true)) return;
  try {
    saveRules(rules.filter(row => row.prefix !== mapping.value));
    rematch = true;
    managerForm(editProject.value);
    feedback('已解除网页关联。');
  } catch (err) { feedback(err.message, true); }
};
$('organize').onclick = () => {
  const url = new URL('/', endpoint);
  if (target) {
    url.searchParams.set('projectId', target.id);
    if (group.value.trim()) url.searchParams.set('collection', group.value.trim());
  }
  if(!target)url.searchParams.set('view','home');
  window.open(url.href, '_blank', 'noopener,noreferrer');
};

async function shortcut() {
  if (!globalThis.chrome?.commands) return;
  try {
    const action = (await chrome.commands.getAll()).find(row => row.name === '_execute_action');
    $('shortcut').textContent = action?.shortcut ? '唤回 · ' + action.shortcut : '未分配快捷键 · 去设置';
  } catch { $('shortcut').textContent = '快捷键设置'; }
}
$('shortcut').onclick = () => {
  const scheme = /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome';
  chrome.tabs.create({ url: scheme + '://extensions/shortcuts' }).catch(() => {
    $('shortcut').textContent = scheme + '://extensions/shortcuts';
  });
};
function switchSource(next) {
  pageSource = next;
  history.replaceState(null, '', '#' + encodeURIComponent(JSON.stringify(next)));
  $('receipt').hidden = $('manager').hidden = true;
  $('editor').hidden = false;
  // Never retry a failed lookup on another page with the previous page's selection.
  selectTarget('');
  clearImage();
  nameField.value = '';
  void refresh(true);
  source.focus();
}
function finishSwitch(change) {
  if (busy) return;
  const next = pendingSource;
  pendingSource = undefined;
  $('switch').hidden = true;
  if (change) switchSource(next);
  update();
}
$('stay').onclick = () => finishSwitch(false);
$('change').onclick = () => finishSwitch(true);
globalThis.chrome?.runtime?.onMessage?.addListener((request, sender, reply) => {
  if (sender.id !== chrome.runtime.id || request.type !== 'collect') return;
  chrome.windows.getCurrent().then(({ id }) => reply({ windowId: id }));
  const next = request.source;
  void shortcut();
  if ($('confirm').open) return true;
  if (next.prefix && next.prefix === pageSource?.prefix) {
    if (pendingSource) finishSwitch(false);
    if (!busy && !$('receipt').hidden) $('again').click();
    else if (!busy && !$('editor').hidden) {
      if (!picture) source.focus();
      if (!$('connection').classList.contains('online')) void refresh();
    }
    return true;
  }
  if (busy || !$('manager').hidden || picture || nameField.value.trim()) {
    pendingSource = next;
    $('switch-title').textContent = '切换到 ' + (next.label || next.site || '新来源') + '？';
    $('switch').hidden = false;
    update();
  } else switchSource(next);
  return true;
});
window.addEventListener('focus', shortcut);
void shortcut();
void refresh(true);
