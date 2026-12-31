import {usagePanel} from './usage.js';
import {standardsPanel} from './standards.js';
import { onboardingPanel } from './onboarding.js';
import { storagePanel } from './storage.js';
import { sections, enableImport } from './sections.js';
import { modelCenter } from './model-center.js';
import { handoffCenter } from './handoff-ui.js';
import { createWorkflowClient } from './ui/api.js';
import { createStore } from './ui/store.js';
import { renderFactoryPreview, createHomeView, createPlanView, createTestsView, createArchiveView } from '../../web/src/index.tsx';
import { t, bi, formatStamp, labelProgress } from './ui/i18n.js';
import sample from '../examples/ui-cases.json';

const commands = [
  ['full', '完整工作台', 'Project workspace'], ['panel', '当前目录', 'Current folder'],
  ['task', '新建任务', 'New task · UI, bug, technical change'],
  ['brief', '需求规划', 'Plan from a brief'], ['tasks', '任务记录', 'Task history'], ['assets', '设计资源', 'Design assets'],
  ['workflow', '项目交付', 'Project delivery'], ['status', '交付状态', 'Progress'],
  ['test', '测试中心', 'Test center'],
  ['factory', 'DevBaton · 任务、验收与合入', 'DevBaton · tasks, evidence and merge checks'],
  ['verify', '跨平台功能验收', 'Select platform and verify evidence'],
  ['web', 'Web 页面与组件验收', 'Browser and component tests'],
  ['board', '鸿蒙设备验收', 'OpenHarmony and HarmonyOS'],
  ['mobile', '移动端验收', 'Android and iOS'],
  ['qt', 'Qt 桌面验收', 'Qt Widgets and QML'],
  ['testui', '导出 UI 测试', 'Export UI tests'],
  ['review', '评审', 'Review'], ['pr', '合并请求', 'Pull requests'], ['read', '读取交接', 'Read handoff'],
  ['settings', '目录绑定', 'Folder bindings'], ['plan', '任务编排', 'Plan tasks and assign agents'], ['help', '命令帮助', 'Command guide']
];
const progress = { open: 'open', doing: 'doing', verify: 'verify', done: 'done' };

async function request(path, data) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'X-UIForge-Inbox': '1', 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(['/storage','/onboarding'].includes(path) ? 120000 : data?.catalog ? 35000 : 15000),
    body: JSON.stringify(data)
  });
  const body = await res.json();
  if (!res.ok) throw Error(body.error || '服务暂不可用');
  return body;
}

export function workbench({ $, element, mac, standalone, initial, call, tasks, refresh, refreshProjects, go, choose, projects, forget, activeProject, reloadDesigns }) {
  const list = $('projectList');
  const pages = sections({ $, element, request, refresh, choose, forget });
  if (standalone) enableImport({ $, request, active: activeProject, reload: reloadDesigns });

  const store = createStore();
  const wf = createWorkflowClient({ standalone, call });
  if(standalone){
    window.addEventListener('devbaton-models-saved',e=>wf.clearCache(e.detail.projectId));
    window.addEventListener('storage',e=>{
      const prefix='devbaton.models.';
      if(e.key?.startsWith(prefix))window.dispatchEvent(new CustomEvent('devbaton-models-saved',
        {detail:{projectId:e.key.slice(prefix.length)}}));
    });
  }

  let selected;
  if(standalone)standardsPanel({$,wf,active:()=>selected});
  if(standalone)onboardingPanel({$,element,request,create:pages.create,active:()=>selected});
  let openModels = new URLSearchParams(location.search).get('models') === '1';
  const storage = standalone && storagePanel({$,element,request});
  const usage = standalone && usagePanel({$,wf});
  const models = standalone && modelCenter({ $, element, request });
  const handoffs = standalone && handoffCenter({ $, element, request, refresh });

  const openModelsModal = () => { if (!$('modelsOpen').hidden) $('modelsOpen').click(); };
  const openBindingsModal = () => { if (!$('openBindings').hidden) $('openBindings').click(); };

  const homeView = createHomeView({
    $, element, call, wf, go, store, tasks, refresh,
    openModels: openModelsModal,
    openBindings: openBindingsModal
  });
  const planView = createPlanView({ $, element, call, wf, go, store, tasks, projects:available, openModels:standalone ? openModelsModal : undefined });
  const testsView = createTestsView({ $, element, call, wf, go, store });
  const archiveView = createArchiveView({ $, element, call, wf, go, store });

  function available() {
    return projects().filter(p => !p.example);
  }

  function picker() {
    const query = $('searchProjects').value.trim().toLowerCase();
    const rows = available();
    list.replaceChildren();
    const empty=!rows.length;
    $('firstPick').classList.toggle('no-projects',empty);
    for(const [tag,key] of [['h1',empty?'project.start':'project.pickTitle'],['p',empty?'project.startHint':'project.pickHint']]){
      const item=$('firstPick').querySelector(tag);
      item.dataset.i18n=key;
      item.textContent=t(key);
    }
    $('searchProjects').hidden = rows.length < 6;
    for (const p of rows) {
      if ((p.label + ' ' + p.id).toLowerCase().indexOf(query) < 0) continue;
      const row = element('li', '');
      row.dataset.projectId = p.id;
      const link = element('button', p.label, 'chooseProject');
      link.dataset.selectProject = p.id;
      link.onclick = () => choose(p.id);
      if (selected?.id === p.id) link.setAttribute('aria-current', 'true');
      link.append(element('small', !p.online ? t('project.offline') : p.profile === 'inbox' ? t('project.inbox') : p.profile === 'candidate' ? t('project.candidate') : t('project.connected')));
      const remove = element('button', t('common.delete'), 'removeProject');
      remove.setAttribute('aria-label', bi('删除项目 ', 'Remove ') + p.label);
      remove.onclick = () => pages.remove(p);
      row.append(link);
      if(!p.preview||p.profile==='inbox')row.append(remove);
      list.append(row);
    }
    $('emptyResults').hidden = !!list.childElementCount || !rows.length;
  }

  $('searchProjects').oninput = picker;
  const reloadProjects=$('refreshProjects');
  reloadProjects.textContent=bi('刷新项目','Refresh projects');
  reloadProjects.onclick=async()=>{
    if(reloadProjects.disabled)return;
    reloadProjects.disabled=true;
    reloadProjects.textContent=bi('刷新中…','Refreshing…');
    try {
      await refreshProjects();
      if($('pickProject').open||!$('firstPick').hidden)picker();
      reloadProjects.textContent=bi('刷新项目','Refresh projects');
    } catch {
      reloadProjects.textContent=bi('刷新失败，重试','Refresh failed. Retry');
    } finally {reloadProjects.disabled=false;}
  };
  $('switchProject').onclick = () => {
    $('searchProjects').value = '';
    picker();
    $('switchList').append($('pickerPanel'));
    $('pickProject').showModal();
    void reloadProjects.onclick();
    if (!$('searchProjects').hidden) $('searchProjects').focus();
  };
  $('pickProject').onclose = () => {
    if (!$('pickProject').open) $('firstPick').append($('pickerPanel'));
  };

  for (const [key, screen] of Object.entries({
    home: 'home',
    planNav: 'plan',
    testsNav: 'tests',
    assets: 'assets',
    archiveNav: 'archive',
    firstFactory: 'factory',
    homeFactory: 'factory',
    startTask: 'task',
    startBrief: 'brief'
  })) {
    $(key).onclick = () => go(screen);
  }

  for (const id of ['moreMenu', 'newAction']) {
    const menu = $(id);
    const trigger = menu.querySelector('summary'), panel = menu.querySelector('div');
    function place() {
      if (!menu.open || !trigger.getClientRects().length) return;
      const rect = trigger.getBoundingClientRect();
      const edge = 8, gap = 6;
      const width = document.documentElement.clientWidth, height = window.innerHeight;
      if (rect.bottom <= 0 || rect.top >= height) { menu.open = false; return; }
      const below = height - rect.bottom - gap - edge, above = rect.top - gap - edge;
      const up = below < panel.scrollHeight + 2 && above > below;
      const left = id === 'moreMenu' && width > 920 ? rect.left : rect.right - panel.offsetWidth;
      panel.style.maxHeight = Math.max(0, up ? above : below) + 'px';
      panel.style.left = Math.max(edge, Math.min(left, width - edge - panel.offsetWidth)) + 'px';
      panel.style.top = (up ? rect.top - gap - panel.offsetHeight : rect.bottom + gap) + 'px';
    }
    menu.addEventListener('toggle', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { capture: true, passive: true });
    document.addEventListener('click', e => { if (!menu.contains(e.target) || e.target.closest('button')) menu.open = false; });
    menu.addEventListener('keydown', e => { if (e.key === 'Escape') { menu.open = false; trigger.focus(); } });
  }

  let active;
  function board(project) {
    active = project;
    const records = () => tasks(project.id);
    $('boardTitle').textContent = project.label || project.id;
    $('boardRecords').onclick = records;
    for (const mode of ['task', 'brief']) {
      const button = $(mode === 'task' ? 'boardTask' : 'boardBrief');
      button.hidden = !standalone;
      button.onclick = () => { $('projectBoard').close(); go(mode, project.id); };
    }
    $('boardPlan').hidden = !standalone;
    $('boardPlan').onclick = () => { $('projectBoard').close(); go('plan', project.id); };
    $('boardRuns').hidden = project.profile === 'inbox';
    if (!$('boardRuns').hidden) $('boardRuns').href = '/?view=factory&projectId=' + encodeURIComponent(project.id);
    else $('boardRuns').removeAttribute('href');

    if (!$('projectBoard').open) $('projectBoard').showModal();
    lanes(project, $('columns'));
  }

  function lanes(project, container) {
    const records = () => tasks(project.id);
    container.replaceChildren();
    for (const status of Object.keys(progress)) {
      const label = labelProgress(status);
      const column = element('div', '', 'lane');
      const heading = element('b', label);
      column.append(heading, element('small', t('common.loading')));
      container.append(column);
      call('task', { projectId: project.id, action: 'list', status, limit: 12 }).then(({ items, total }) => {
        if (!column.isConnected) return;
        heading.textContent = label + ' · ' + total;
        column.replaceChildren(heading);
        if (!total) column.append(element('small', bi('暂无任务', 'No tasks')));
        for (const item of items) {
          const button = element('button', item.title);
          button.append(element('small', [item.taskId, formatStamp(item.createdAt, item.updatedAt)].filter(Boolean).join(' · ')));
          button.onclick = () => tasks(project.id, item.taskId);
          column.append(button);
        }
        if (total > items.length) {
          const more = element('button', t('home.allRecords'), 'subtle');
          more.onclick = records;
          column.append(more);
        }
      }).catch(e => column.replaceChildren(heading, element('small', e.message)));
    }
  }

  $('projectBoard').onclose = () => { if (!$('projectBoard').open) active = null; };

  function directory(view, project) {
    if(selected?.id!==project?.id){
      wf.clearCache();
      store.nextEpoch();
      $('projectBoard').close();
    }
    selected = project;
    store.setProject(project);
    store.state.view = view || 'home';
    if (view !== 'plan' || !project?.online) planView.stopPoll();

    if (models) models(project);
    if (usage) usage(project);
    if (handoffs) handoffs(project);
    if (models && openModels && project && !$('modelsOpen').hidden) {
      openModels = false;
      $('modelsOpen').click();
    }

    if(storage)storage(project);
    $('setupOpen').hidden=!standalone;
    $('standardsOpen').hidden=$('setupOpen').hidden||!project?.online||project.profile==='inbox';
    $('setupLabel').textContent=document.documentElement.lang==='en'?'Setup':'安装与接入';
    $('pickerPanel').dataset.preview=String(!!project?.preview||projects().some(p=>p.preview));
    $('newProjectEntry').hidden=!standalone||!project;
    const ready = !!project?.online, first = !project;
    const previewFactory = !ready && view==='plan' && new URLSearchParams(location.search).get('view')==='factory';
    renderFactoryPreview($('factoryPreview'), previewFactory, available(), go);
    const showingHome = !first && (view === 'home' || !ready);
    const showingPlan = !first && ready && view === 'plan';
    const showingTests = !first && ready && view === 'tests';
    const showingArchive = !first && ready && view === 'archive';
    const showingAssets = !first && ready && view === 'assets';

    $('projectHome').hidden = !showingHome;
    $('planPage').hidden = !showingPlan;
    $('testsPage').hidden = !showingTests;
    $('archivePage').hidden = !showingArchive;
    $('firstPick').hidden = !first;
    document.body.classList.toggle('picking-project',first);
    $('welcome').hidden = true;
    $('switchProject').hidden = first;
    $('projectName').textContent = project?.label || '';
    $('switchProject').title = (project?.label || '') + ' · ' + t('project.switch');
    $('projectInitial').textContent = Array.from(project?.label || '')[0] || '';
    $('newAction').open = false;

    $('sectionTitle').hidden = !showingAssets;
    $('routeTitle').textContent = t('assets.title');
    const showStudio = showingAssets && project.profile !== 'inbox';
    $('openStudio').hidden = !showStudio;
    if (showStudio) $('openStudio').href = '/workflows/' + encodeURIComponent(project.id) + '/studio/';

    for (const [key, screen] of Object.entries({
      home: 'home',
      planNav: 'plan',
      testsNav: 'tests',
      assets: 'assets',
      archiveNav: 'archive'
    })) {
      $(key).hidden = first;
      $(key).setAttribute('aria-pressed', key === 'home' ? showingHome || !view : screen === view);
    }

    if (first || $('pickProject').open) {
      $('searchProjects').value = '';
      picker();
    } else list.replaceChildren();

    if (showingHome) homeView.render(project);
    else if (showingPlan) planView.render(project);
    else if (showingTests) testsView.render(project);
    else if (showingArchive) archiveView.render(project);
  }

  $('tasks').addEventListener('close', () => {
    if (active && $('projectBoard').open) board(active);
    if (selected && !$('projectHome').hidden) homeView.render(selected);
    if (selected && !$('archivePage').hidden) archiveView.render(selected);
    if (selected && !$('planPage').hidden) planView.render(selected);
  });

  for (const button of document.querySelectorAll('[data-close], .dlg-close')) {
    if (!button.onclick) button.onclick = () => button.closest('dialog')?.close();
  }
  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.addEventListener('click', e => {
      if (e.target !== dlg || e.detail === 0 || dlg.inert) return;
      const cancelBtn = dlg.querySelector('[data-close], .dlg-close');
      if (cancelBtn?.disabled) return;
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
    });
  }

  function search() {
    const q = $('commandSearch').value.trim().toLowerCase().replace(/^\$?devbaton\s*/, '').replace(/^--?/, '');
    const matches = commands.filter(item => item.join(' ').toLowerCase().includes(q));
    $('commandRows').replaceChildren(...matches.map(([id, cn, en]) => {
      const cmd = '$devbaton' + (['full', 'task', 'brief', 'plan', 'factory', 'test', 'assets', 'read', 'help', 'verify', 'web', 'board', 'mobile', 'qt'].includes(id) ? '-' : ' -') + id;
      const button = element('button', '');
      button.append(element('code', cmd), element('span', cn), element('small', en));
      button.onclick = async () => {
        try { await navigator.clipboard.writeText(cmd); $('commandTip').textContent = t('common.copied') + '  ' + cmd; }
        catch { $('commandSearch').value = cmd; $('commandSearch').select(); $('commandTip').textContent = mac ? bi('按 ⌘ C 复制', 'Press ⌘ C to copy') : bi('按 Ctrl C 复制', 'Press Ctrl C to copy'); }
      };
      return button;
    }));
    $('commandTip').textContent = matches.length ? t('dlg.commandTip') : bi('无匹配命令', 'No matching commands');
  }

  $('helpEntry').hidden = !standalone;
  $('helpEntry').onclick = () => {
    $('commandSearch').value = '';
    search();
    $('commands').showModal();
    $('commandSearch').focus();
  };
  $('commandSearch').oninput = search;
  $('commandSearch').onkeydown = e => {
    if (e.key === 'Escape') { e.preventDefault(); $('commands').close(); }
    if (e.key === 'Enter' && !e.isComposing) $('commandRows').firstChild?.click();
  };
  if (standalone) document.addEventListener('keydown', e => {
    if (e.isComposing || document.querySelector('dialog[open]') || e.target.closest('textarea,input,select,[contenteditable]')) return;
    if (e.key === '?' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      $('helpEntry').click();
    }
  });

  initExport($);

  return {
    directory,
    invalidate:id=>wf.clearCache(id),
    board,
    deepLink() {
      if(initial.get('setup')==='1'&&new URLSearchParams(location.search).get('view')!=='factory'&&!$('setupOpen').hidden)$('setupOpen').click();
      if (initial.get('view') === 'new-project') pages.create();
      if (initial.get('view') === 'storage' && !$('storageOpen').hidden) $('storageOpen').click();
      if (initial.get('view') === 'help') $('helpEntry').click();
      if (initial.get('view') === 'testui') {
        try {
          const key = 'devbaton.ui.export', saved = sessionStorage.getItem(key);
          sessionStorage.removeItem(key);
          if (saved) {
            const data = JSON.parse(saved);
            if (!Array.isArray(data.cases) || !data.cases.length) throw Error(bi('无可用的页面用例', 'No usable page cases'));
            $('caseInput').value = JSON.stringify(data, null, 2);
            $('exportSummary').textContent = bi('已带入 ' + data.cases.length + ' 条用例，请选择导出格式。', 'Loaded ' + data.cases.length + ' case(s). Choose an export format.');
          }
        } catch {
          $('caseInput').value = '';
          $('exportSummary').textContent = bi('未读取到用例，请重新导入。', 'Could not read cases. Please import again.');
        }
        $('testKit').click();
      }
      if (['#review', '#pr'].includes(location.hash) && selected) {
        go('plan', selected.id, false);
      }
    }
  };
}

function initExport($) {
  let target, output, version = 0;
  const example = () => JSON.stringify(sample, null, 2);
  function reset() {
    ++version;
    output = null;
    $('generate').disabled = false;
    $('exportSummary').textContent = '';
    previewCases();
    for (const key of ['copyTests', 'downloadTests', 'exportCode']) $(key).hidden = true;
  }
  function previewCases(){
    const content=$('caseInput').value.trim();
    const list=$('exportCases');
    list.replaceChildren();
    let rows;
    try{
      const data=content?JSON.parse(content):[];
      rows=Array.isArray(data)?data:data?.cases;
      if(!Array.isArray(rows))throw Error();
    }catch{
      $('exportCount').textContent=bi('格式有误，请展开高级编辑','Invalid format. Check the advanced editor.');
      return;
    }
    $('exportCount').textContent=bi(rows.length+' 条用例',rows.length+' cases');
    if(!rows.length)list.textContent=bi('可从测试中心带入草案用例，或载入模板查看示例。','Choose draft cases in Test center or load a sample.');
    for(const item of rows.slice(0,30)){
      const row=document.createElement('div');
      const title=document.createElement('strong');
      title.textContent=String(item?.title||item?.id||'—')+' · '+(item?.steps?.length||0)+bi(' 步',' steps');
      row.append(title,document.createTextNode(String(item?.expected||'')));
      list.append(row);
    }
    if(rows.length>30)list.append(bi('仅预览前 30 条，导出包含全部用例。','Showing 30. All cases will be exported.'));
  }
  $('testKit').onclick = () => {
    $('caseEditor').open=false;
    previewCases();
    $('uiKit').showModal();
  };
  $('caseInput').placeholder = bi('粘贴用例 JSON 或打开文件', 'Paste case JSON or open a file');
  $('caseInput').oninput = reset;
  $('restoreExample').onclick = () => { $('caseInput').value = example(); reset(); };
  $('caseFile').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    reset();
    if (file.size > 512 * 1024) { $('exportSummary').textContent = bi('请使用不超过 512 KiB 的 JSON 文件', 'Please choose a JSON file under 512 KiB'); return; }
    const v = version;
    try {
      const text = await file.text();
      if (version === v) { $('caseInput').value = text; previewCases(); }
    } catch { if (version === v) $('exportSummary').textContent = bi('无法读取文件', 'Failed to read file'); }
  };
  const formats = document.querySelectorAll('[data-format]');
  for (const button of formats) button.onclick = () => {
    target = button.dataset.format;
    for (const b of formats) b.setAttribute('aria-pressed', b === button);
    reset();
  };
  formats[0].click();
  $('generate').onclick = async () => {
    reset();
    const v = version;
    $('generate').disabled = true;
    try {
      if (!$('caseInput').value.trim()) throw Error(bi('请先带入用例或载入模板。','Open cases or load the example first.'));
      let input;
      try { input=JSON.parse($('caseInput').value); }
      catch { throw Error(bi('用例格式有误，请检查文件或展开高级编辑。','Invalid case file. Check the advanced editor.')); }
      if (input?.version !== undefined && !['devbaton/ui-cases/v1', 'uiforge/page-cases/v1'].includes(input.version))
        throw Error(bi('无法识别用例版本', 'Unrecognized case version'));
      const result = await request('/export-ui', { target, cases: Array.isArray(input) ? input : input.cases });
      if (v !== version) return;
      output = result;
      $('exportCode').value = output.source;
      for (const key of ['copyTests', 'downloadTests', 'exportCode']) $(key).hidden = false;
      $('exportSummary').textContent = output.filename + bi(' · 尚未执行', ' · Not executed');
    } catch (e) { if (v === version) $('exportSummary').textContent = e.message; }
    finally { if (v === version) $('generate').disabled = false; }
  };
  $('downloadTests').onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([output.source], { type: output.mime }));
    link.download = output.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  $('copyTests').onclick = async () => {
    try { await navigator.clipboard.writeText(output.source); $('exportSummary').textContent = output.filename + bi(' · 已复制，尚未执行', ' · Copied, not executed'); }
    catch { $('exportCode').select(); }
  };
}
