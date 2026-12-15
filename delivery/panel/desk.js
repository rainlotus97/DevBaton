'use strict';

// Local line icons share a single grid. Paths are static, labels use text nodes.
const deskGlyphs = {
  home: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  workbench: 'M4 17 3 21l4-1L21 6l-3-3Z M14 7l3 3 M3 3v7m-3-4h7',
  requirements: 'm12 3 10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
  draft: 'M5 4h3m8 0h3v17H5V4h3 M9 2h6v4H9z M9 11h6 M9 15h4',
  tests: 'M9 3h6m-5 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3 M7 15h10',
  setup: 'M3 6h5m4 0h9M3 12h10m4 0h4M3 18h4m4 0h10 M8 4h4v4H8z M13 10h4v4h-4z M7 16h4v4H7z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 6 6 6-6 6', plus: 'M12 4v16M4 12h16',
  refresh: 'M20 11a8 8 0 1 0-2 7 M20 5v6h-6',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5 M9 12h6M9 16h4',
  box: 'M12 2 2.5 7v10l9.5 5 9.5-5V7z M3 7l9 5 9-5M12 12v10M7 4.7l9.5 5',
  branch: 'M6 7v10M18 7c0 6-9 3-12 10 M8.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M20.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8.5 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  plug: 'm14 7 4-4M17 10l4-4M3 21l5-5m-2-3 6-6 5 5-6 6zM10 5l9 9',
  copy: 'M8 8h13v13H8zM16 5V3H3v13h2',
  play: 'M6 3v18l15-9z', code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  screen: 'M12 18H3V4h18v9M8 21h4m2-10 2 10 2.5-3.5L22 16z',
  shield: 'm12 2 9 4v5q0 7-9 11-9-4-9-11V6zM8 12l3 3 5-6',
  eye: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  check: 'M4 12l5 5L20 6', clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  link: 'M5 5h6m-6 0v14h14v-6M11 13 21 3m-7 0h7v7',
  spark: 'm9 4 2.4 6L18 13l-6.6 2.5L9 22l-2.4-6.5L1 13l5.6-3zM19 2v6m-3-3h6',
  layers: 'M3 5h18v14H3z M3 9h18M7 13h4m-4 3h8',
  phone: 'M6 2h12v20H6zM10 18h4', grid: 'M3 3h18v18H3zM9 3v18M9 9h12',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1'
};
function deskIcon(name, size = 17) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24',
    'aria-hidden': 'true', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    stroke: 'currentColor', fill: 'none', class: 'desk-icon' })) svg.setAttribute(key, value);
  const line = document.createElementNS(svg.namespaceURI, 'path');
  line.setAttribute('d', deskGlyphs[name] || deskGlyphs.file);
  svg.append(line);
  return svg;
}

function iconButton(label, glyph, run, primary = false) {
  const b = button(label, run, primary);
  b.prepend(deskIcon(glyph, 16));
  return b;
}
function decorateDesk() {
  document.querySelectorAll('[data-icon]').forEach(el => el.replaceChildren(deskIcon(el.dataset.icon)));
  document.querySelectorAll('#tabs button,.setup-link').forEach(el => el.prepend(deskIcon(el.dataset.view)));
  $('quick-new').onclick = () => $('draft-new').click();
  $('board-edit').onclick = () => openBoardDraft().catch(report);
  for (const name of ['tasks', 'cases', 'history']) $('show-' + name).onclick = () => {
    boardTab = name;
    showBoardList();
  };
  const finder = $('finder');
  $('quick-find').onclick = () => {
    $('finder-input').value = '';
    searchDesk();
    finder.showModal();
    $('finder-input').focus();
  };
  finder.addEventListener('click', event => { if (event.target === finder) finder.close(); });
  $('finder-input').oninput = searchDesk;
  finder.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); finder.close(); return; }
    const items = [...$('finder-list').querySelectorAll('button')];
    if (event.key === 'Enter' && event.target === $('finder-input')) { event.preventDefault(); items[0]?.click(); }
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = index + (event.key === 'ArrowUp' ? -1 : 1);
    if (next < 0) $('finder-input').focus();
    else items[next % items.length]?.focus();
  });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      $('quick-find').click();
    }
  });
}
function searchDesk() {
  const query = $('finder-input').value.trim().toLowerCase();
  const matches = [
    ...savedDrafts.map(row => ['draft', row.title, '草案 v' + row.version, () => openDraft(row.id), row.id]),
    ...recentRuns.map(row => ['clock', row.title, runLabel(row), () => choose(row.id), row.id]),
    ...[...document.querySelectorAll('#tabs button,.setup-link')].map(el =>
      [el.dataset.view, el.textContent.trim(), '前往', () => el.click()]),
    ['plus','新建需求','操作',() => $('draft-new').click()]
  ].filter(([,label,tag,,key]) => [label,tag,key].join(' ').toLowerCase().includes(query));
  $('finder-list').replaceChildren(...matches.slice(0,40).map(([icon,label,tag,run]) => {
    const link = iconButton(label, icon, () => { $('finder').close(); return run(); });
    link.append(node('small', tag));
    return link;
  }));
  if (!matches.length) $('finder-list').append(node('p', '没有匹配结果', 'muted'));
}

let boardTab = 'tasks', boardDraft, boardRow, boardRun, boardSequence = 0;
async function openBoardDraft(edit = false, id) {
  if (!boardRow) return $('draft-new').click();
  if (draftId() === boardRow.id && (dirty() || draftVersion === boardRow.version)) showDraft();
  else await openDraft(boardRow.id);
  if (view !== 'draft') return;
  if (id) return edit ? editCase(id) : editTask(id);
  if (!edit) return;
  $('fields').open = true;
  $('fields').scrollIntoView({ block: 'start' });
}
const boardChecks = () => project.testChecks || [];
function stageResult(keys) {
  const checks = (boardRun?.evidence || []).filter(row => keys.includes(row.check));
  if (!checks.length) return '';
  if (checks.some(row => ['FAIL','UNAVAILABLE','REVIEW','NOT_RUN'].includes(row.status))) return 'blocked';
  return keys.every(key => checks.some(row => row.check === key && row.status === 'PASS')) ? 'passed' : '';
}
function showFlow() {
  const holder = $('pipeline');
  holder.replaceChildren();
  if (!boardRow && !boardRun && !recentRuns.length) {
    holder.hidden = true;
    return;
  }
  holder.hidden = false;
  const candidate = project.profile === 'candidate' || boardRun?.testOnly;
  const active = boardRun?.phase;
  const end = active === 'complete';
  const tasks = (boardDraft?.tasks || []).filter(row => row.execution?.mode !== 'skip');
  const cases = (boardDraft?.cases || []).filter(test => tasks.some(task => task.id === test.owner));
  const tests = boardChecks();
  const acceptance = tests.filter(id => (project.caseChecks || ['functional']).includes(id));
  const quality = tests.filter(id => !acceptance.includes(id));
  const review = !candidate && project.checks.includes('review');
  const finish = !candidate && project.profile === 'delivery';
  const run = () => boardRun ? choose(boardRun.id) : navigate('tests', boardRow?.id);
  const inspect = () => boardRun ? choose(boardRun.id) : openBoardDraft();
  const status = (when, done) => done ? 'passed' : when ? boardRun.paused || boardRun.waiting ? 'blocked' : 'current' : '';
  const state = key => key === 'passed' ? '已通过' : key === 'blocked' ? '待处理' : key === 'current' ? '进行中' : '';
  const model = [
    ['draft', '需求计划', boardRow ? '第 ' + (boardRun?.draftVersion || boardRow.version) + ' 版' : '待创建', () => openBoardDraft(), active ? 'passed' : 'selected'],
    !candidate && ['code', '开发', tasks.length + ' 个任务', inspect, status(['develop','integrate'].includes(active), active && !['preflight','develop','integrate'].includes(active))],
    quality.length && ['shield', '质量检查', quality.length + ' 项检查', run,
      stageResult(quality) || status(active === 'preflight', false)],
    acceptance.length && ['screen', '功能测试', cases.length + ' 条用例', run, stageResult(acceptance) || status(active === 'test', false)],
    review && ['eye', '独立评审', project.reviewAgent || '只读会话', run, stageResult(['review']) || status(active === 'review', false)],
    [finish ? 'branch' : 'check', candidate ? '测试报告' : finish ? 'Draft PR' : '本地验收',
      end ? (boardRun?.pr ? '已创建' : '已完成') : candidate ? '验收结果' : finish ? (project.simulatedPR ? '本地模拟' : '待授权') : '人工确认',
      run, status(['awaiting_acceptance','publish'].includes(active), end)]
  ].filter(Boolean);
  const split = quality.length > 0 && acceptance.length > 0;
  const n = model.length - (split ? 1 : 0);
  holder.style.setProperty('--columns', n);
  holder.className = split ? 'split' : 'straight';
  const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wires.setAttribute('aria-hidden','true');
  holder.append(wires);
  let column = 0;
  for (const [glyph, title, meta, act, tone] of model) {
    const top = split && glyph === 'shield', bottom = split && glyph === 'screen';
    if (!bottom) column++;
    const b = button('', act);
    b.dataset.station = glyph;
    b.className = 'station ' + tone;
    b.style.setProperty('--col', column);
    b.style.setProperty('--row', top ? 1 : bottom ? 2 : '1 / span 2');
    const info = node('span');
    const caption = tone === 'passed' && glyph === 'draft' ? '已确认' : tone === 'blocked' && glyph === 'screen' && missingDevice(boardRun) ? '设备不可用' :
      glyph === 'branch' || glyph === 'check' ? meta : state(tone) || meta;
    info.append(node('strong',title),node('small', caption));
    const tile = node('span', undefined, 'station-symbol');
    tile.append(deskIcon(glyph, 20));
    b.append(tile, info);
    b.setAttribute('title', title + ' · ' + meta);
    holder.append(b);
  }
  requestAnimationFrame(wireFlow);
}

function wireFlow() {
  const holder = $('pipeline'), svg = holder.querySelector('svg');
  if (!holder.clientWidth || !svg) return;
  const base = holder.getBoundingClientRect();
  const points = [...holder.querySelectorAll('.station')].map(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left - base.left, end: rect.right - base.left, y: (rect.top + rect.bottom)/2 - base.top,
      column: el.style.getPropertyValue('--col'), state: el.className };
  });
  const paths = [];
  for (const a of points) for (const b of points) {
    if (Number(a.column) + 1 !== Number(b.column)) continue;
    const x = a.end + 1, end = b.x - 2, mid = (x + end) / 2;
    const wire = document.createElementNS(svg.namespaceURI, 'path');
    wire.setAttribute('d', 'M'+x+','+a.y+' C'+mid+','+a.y+' '+mid+','+b.y+' '+end+','+b.y);
    if (a.state.includes('passed')) wire.classList.add('ready');
    paths.push(wire);
    if (b.state.includes('current')) { const pulse = wire.cloneNode(); pulse.setAttribute('class','progress'); paths.push(pulse); }
    const arrow = document.createElementNS(svg.namespaceURI,'path');
    arrow.setAttribute('d','M'+(end-4)+','+(b.y-4)+' l4 4 -4 4');
    paths.push(arrow);
  }
  svg.replaceChildren(...paths);
}
new ResizeObserver(wireFlow).observe($('pipeline'));

function crewIcon(role) {
  const el = node('span', undefined, 'crew-icon ' + role);
  el.append(deskIcon(({ developer:'code', qa:'screen', review:'eye', build:'box' })[role], 17));
  return el;
}
function showTeam() {
  const team = $('crew');
  team.replaceChildren();
  const heading = node('div', undefined, 'section-head');
  const candidate = project.profile === 'candidate' || boardRun?.testOnly;
  heading.append(node('h2', candidate ? '测试环境' : 'Agent 分工'),
    button('配置', () => navigate('setup')));
  team.append(heading);
  const seen = new Set();
  const role = (key, label, name, context) => {
    const row = node('div', undefined, 'crew-row');
    const details = node('div');
    details.append(node('strong',label),node('small',name));
    row.append(crewIcon(key), details, node('span', context, 'crew-tag'));
    team.append(row);
    if (name && seen.has(name)) team.dataset.overlap = 'true';
    seen.add(name);
  };
  if (candidate) {
    const checks = boardChecks();
    const acceptance = checks.filter(id => project.caseChecks?.includes(id));
    const other = checks.filter(id => !acceptance.includes(id));
    const engines = {web:'Playwright', arkui:'UITest', command:'项目命令', visual:'视觉比对'};
    const names = acceptance.map(id => engines[project.checkModes?.[id]] || checkLabel(id));
    if (other.length) role('build','质量检查',other.map(checkLabel).join('、'),other.length + ' 项');
    if (acceptance.length) role('qa','验收测试',[...new Set(names)].join('、'),acceptance.length + ' 项');
    if (!checks.length) role('qa','验收测试','未配置检查','待配置');
  } else {
    role('developer','开发',project.defaultAgent || '未配置',project.resumeAgents?.includes(project.defaultAgent) ? '按任务续接' : '独立会话');
    role('qa','测试',project.qaAgent || (boardChecks().length ? '项目检查' : '未配置'), project.qaAgent ? '独立会话' : '自动执行');
    role('review','评审',project.reviewAgent || '未配置','独立只读');
  }
  team.append(node('div', candidate ? '仅执行机器检查' : project.demo ? '本地演练 · 不消耗模型额度' :
    project.policy ? '并发上限 ' + project.policy.concurrency + ' · 返修上限 ' + project.policy.maxRepairs + ' 次' : '等待项目配置', 'crew-foot'));
}
function showBoardList() {
  const list = $('board-list');
  const tasks = boardDraft?.tasks || [], cases = boardDraft?.cases || [];
  const groups = { tasks, cases, history: recentRuns };
  for (const [name, label] of [['tasks','任务'],['cases','验收用例'],['history','运行记录']]) {
    const tab = $('show-' + name);
    tab.setAttribute('aria-pressed', String(boardTab === name));
    tab.replaceChildren(document.createTextNode(label),node('span',String(groups[name].length)));
  }
  $('board-edit').textContent = boardTab === 'history' ? '功能测试与 PR' : boardTab === 'cases' ? '编辑用例' : '编辑计划';
  $('board-edit').onclick = () => boardTab === 'history' ? navigate('tests', boardRow?.id) :
    openBoardDraft(boardTab === 'cases', boardTab === 'cases' ? cases[0]?.id : undefined).catch(report);
  list.replaceChildren();
  if (!groups[boardTab].length) {
    const empty = node('div', undefined, 'desk-empty');
    empty.append(deskIcon('layers', 24),node('span',boardTab === 'history' ? '暂无运行记录' : '还没有' + (boardTab === 'cases' ? '验收用例' : '任务')),
      button(boardTab === 'history' ? '去测试' : '新建需求', () => boardTab === 'history' ? navigate('tests') : $('draft-new').click()));
    list.append(empty);
  }
  for (const item of groups[boardTab]) {
    const history = boardTab === 'history', test = boardTab === 'cases';
    const b = button('', history ? () => choose(item.id) :
      () => boardRun && boardRun.draftVersion !== boardRow?.version ? choose(boardRun.id) : openBoardDraft(test, item.id));
    b.className = 'desk-row';
    const main = node('span');
    const stepCount = item.steps?.length || 0;
    const unit = boardRun?.units?.[item.id];
    const title = history ? runLabel(item) : test ? stepCount + ' 步' : unit ? stateLabel(unit.state) : executionLabel(item.execution);
    const secondary = history ? [item.candidateSha?.slice(0,10) || 'v' + item.draftVersion, formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ') :
      test ? item.id : [item.id, item.dependsOn?.length && '依赖 ' + item.dependsOn.join('、')].filter(Boolean).join(' · ');
    main.append(node('strong', item.title || item.expected || item.id),node('small',secondary));
    b.append(deskIcon(history ? 'clock' : test ? 'screen' : 'draft'),main,node('span',title,'desk-tag'), deskIcon('right',15));
    list.append(b);
  }
  if (boardTab === 'tasks' && tasks.length > 0 && project.profile !== 'candidate') {
    const more = iconButton('安排任务', 'plus', async () => {
      await openBoardDraft();
      if (view === 'draft') document.querySelector('.task-planner')?.scrollIntoView({ block: 'center' });
    });
    more.className = 'add-link';
    list.append(more);
  }
}

async function paintBoard(focus) {
  const ticket = ++boardSequence;
  const row = focus ? savedDrafts.find(d => d.id === focus.draftId) : savedDrafts.find(d => d.id === draftId()) || savedDrafts[0];
  const run = focus || recentRuns.find(r => r.draftId === row?.id && r.draftVersion === row?.version);
  const version = run?.draftVersion || row?.version;
  const draft = row?.id === draftId() && draftVersion === version && loadedDraft ? JSON.parse(loadedDraft) : null;
  const [source, info] = await Promise.all([
    row && !draft ? call('get_draft', { draftId: row.id, version }) : null, run ? call('run_status', { runId: run.id }) : null
  ]);
  if (ticket !== boardSequence || view !== 'home') return;
  boardDraft = source?.draft || draft;
  if (info) {
    const cases = new Set(info.caseExpectations.map(item => item.id));
    boardDraft = { ...boardDraft, tasks: info.tasks,
      cases: boardDraft?.cases.filter(item => cases.has(item.id)) || info.caseExpectations };
  }
  boardRow = row;
  boardRun = info;
  const name = node('div',undefined,'board-name');
  name.append(node('h2', info?.title || boardDraft?.title || '创建第一份需求'));
  const tags = node('div', undefined, 'board-tags');
  tags.append(node('span', info ? runLabel(info) : row ? '草案 v' + row.version : '待规划',
    'desk-tag ' + (info?.paused ? 'blocked' : info?.phase === 'complete' ? 'passed' : '')));
  if (row?.baseSha || project.baseSha) tags.append(deskIcon('branch',14), node('span', (info?.candidateSha || row?.baseSha || project.baseSha).slice(0,9),'code'));
  name.append(tags);
  const actions = node('div',undefined,'toolbar');
  if (info) actions.append(iconButton(info.paused ? '查看阻塞' : info.phase === 'complete' ? '查看结果' : '查看运行', 'arrow', () => choose(info.id), true));
  else if (row) actions.append(iconButton('去测试', 'play', () => navigate('tests', row.id)), iconButton('打开计划','arrow',() => openBoardDraft(), true));
  else actions.append(iconButton('新建需求','plus',() => $('draft-new').click(),true));
  $('resume').replaceChildren(name,actions);
  showFlow();
  showTeam();
  showBoardList();
}
