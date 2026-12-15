import { bi, getLang } from './ui/i18n.js';

export function handoffCenter({ $, element, request, refresh }) {
  const entry = $('handoffEntry');
  const dialog = $('handoffDialog');
  if (!entry || !dialog) return () => {};

  let currentProject = null;
  let activeTab = 'send';
  let busy = false;
  let lastState = null;

  const setStatus = (msg, isError = false) => {
    const el = $('handoffStatus');
    el.textContent = msg || '';
    el.className = isError ? 'danger' : '';
  };

  function renderTabs() {
    $('handoffTabSend').setAttribute('aria-pressed', String(activeTab === 'send'));
    $('handoffTabReceive').setAttribute('aria-pressed', String(activeTab === 'receive'));
    $('handoffSendPane').hidden = activeTab !== 'send';
    $('handoffReceivePane').hidden = activeTab !== 'receive';
  }

  function renderState(data) {
    lastState = data;
    const summary = $('handoffRepoInfo');
    const unsupported = $('handoffUnsupported');
    const body = $('handoffBody');

    if (!data?.supported) {
      summary.textContent = currentProject?.label || '';
      unsupported.textContent = data?.reason || bi('当前项目暂不支持跨设备交接', 'Device handoff is not available for this project');
      unsupported.hidden = false;
      body.hidden = true;
      return;
    }

    unsupported.hidden = true;
    body.hidden = false;
    const r = data.repo;
    summary.textContent = `${r.branch} · ${r.originIdentity} · ${r.clean ? bi('工作区干净', 'Clean working tree') : bi(`${r.dirtyCount} 项未提交改动`, `${r.dirtyCount} uncommitted change(s)`)}`;

    const lanBox = $('handoffLanResult');
    if (data.activeLan) {
      lanBox.hidden = false;
      $('handoffLanCode').textContent = data.activeLan.code;
      $('handoffLanUrls').replaceChildren(
        ...data.activeLan.urls.map(u => {
          const row = element('div', '', 'handoffUrlRow');
          const codeEl = element('code', u);
          const copyBtn = element('button', bi('复制', 'Copy'), 'subtle');
          copyBtn.type = 'button';
          copyBtn.onclick = () => navigator.clipboard?.writeText(u).then(() => setStatus(bi('已复制局域网地址', 'Copied LAN URL')));
          row.append(codeEl, copyBtn);
          return row;
        })
      );
      $('handoffLanExpire').textContent = bi('一次性有效，过期时间：', 'One-time use, expires ') + new Date(data.activeLan.expiresAt).toLocaleTimeString(getLang() === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' });
    } else {
      lanBox.hidden = true;
    }

    const hist = $('handoffHistory');
    const rows = [
      ...(data.history?.exports || []).map(x => ({ ...x, dirKind: 'out', dir: bi('交出', 'Sent'), at: x.updatedAt || x.createdAt })),
      ...(data.history?.imports || []).map(x => ({ ...x, dirKind: 'in', dir: bi('接手', 'Received'), at: x.importedAt }))
    ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8);

    hist.replaceChildren();
    if (!rows.length) {
      hist.append(element('small', bi('暂无交接记录', 'No handoff history yet')));
      return;
    }
    for (const row of rows) {
      const item = element('div', '', 'handoffHistRow');
      const title = element('span', `${row.dir} · ${row.branch} · ${row.handoffId}`);
      const meta = element('small', `${row.mode === 'completed' ? bi('已完成', 'Completed') : bi('接力中', 'In Progress')}${row.status === 'handed_off' ? bi(' · 对端已接手', ' · Received') : ''}`);
      item.append(title, meta);
      if (row.dirKind === 'in') {
        const rb = element('button', bi('回滚', 'Rollback'), 'subtle');
        rb.type = 'button';
        rb.onclick = async () => {
          if (busy) return;
          busy = true;
          setStatus(bi('正在回滚…', 'Rolling back…'));
          try {
            await request('/handoff', { action: 'rollback', projectId: currentProject.id, handoffId: row.handoffId });
            setStatus(bi(`已回滚至 ${row.handoffId} 导入前状态`, `Rolled back to state before ${row.handoffId}`));
            await inspect();
            if (typeof refresh === 'function') refresh();
          } catch (e) {
            setStatus(e.message, true);
          } finally { busy = false; }
        };
        item.append(rb);
      }
      hist.append(item);
    }
  }

  async function inspect() {
    if (!currentProject) return;
    setStatus(bi('正在检查仓库状态…', 'Inspecting repository…'));
    try {
      const data = await request('/handoff', { action: 'inspect', projectId: currentProject.id });
      renderState(data);
      setStatus('');
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  $('handoffTabSend').onclick = () => { activeTab = 'send'; renderTabs(); };
  $('handoffTabReceive').onclick = () => { activeTab = 'receive'; renderTabs(); };
  $('handoffClose').onclick = () => dialog.close();
  $('handoffRefresh').onclick = () => inspect();

  $('handoffShareLan').onclick = async () => {
    if (busy || !currentProject) return;
    busy = true;
    setStatus(bi('正在开启局域网交接通道…', 'Starting LAN relay…'));
    try {
      const data = await request('/handoff', {
        action: 'share_lan',
        projectId: currentProject.id,
        mode: $('handoffMode').value,
        note: $('handoffNote').value.trim(),
        allowSensitive: $('handoffAllowSensitive').checked
      });
      renderState({ ...lastState, activeLan: data.activeLan, history: data.history });
      setStatus(bi('已开启局域网接力，请在另一台设备输入地址与 6 位配对码', 'LAN relay ready. Enter the URL and 6-digit code on the other device.'));
    } catch (e) {
      setStatus(e.message, true);
    } finally { busy = false; }
  };

  $('handoffStopLan').onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const data = await request('/handoff', { action: 'stop_lan', projectId: currentProject?.id });
      renderState({ ...lastState, activeLan: null, history: data.history });
      setStatus(bi('已关闭局域网交接通道', 'Closed LAN relay'));
    } catch (e) {
      setStatus(e.message, true);
    } finally { busy = false; }
  };

  $('handoffExportFile').onclick = async () => {
    if (busy || !currentProject) return;
    busy = true;
    setStatus(bi('正在打包代码与任务状态…', 'Packaging code and tasks…'));
    try {
      const data = await request('/handoff', {
        action: 'export_file',
        projectId: currentProject.id,
        mode: $('handoffMode').value,
        note: $('handoffNote').value.trim(),
        allowSensitive: $('handoffAllowSensitive').checked
      });
      const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: data.mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = data.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      renderState({ ...lastState, history: data.history });
      setStatus(bi(`已导出交接包 ${data.handoffId}`, `Exported bundle ${data.handoffId}`));
    } catch (e) {
      setStatus(e.message, true);
    } finally { busy = false; }
  };

  async function runPullLan(backupAndOverwrite = false) {
    if (busy || !currentProject) return;
    const url = $('handoffPeerUrl').value.trim();
    const code = $('handoffPeerCode').value.trim();
    if (!url || !code) return setStatus(bi('请输入对端局域网地址和 6 位配对码', 'Enter peer LAN URL and 6-digit code'), true);
    busy = true;
    $('handoffOverwriteBox').hidden = true;
    setStatus(bi('正在校验并拉取代码与任务…', 'Verifying and pulling code & tasks…'));
    try {
      const data = await request('/handoff', {
        action: 'pull_lan',
        projectId: currentProject.id,
        url,
        code,
        backupAndOverwrite
      });
      setStatus(bi(`接手完成（${data.handoffId}），同步 ${data.importedTasks?.length || 0} 条任务`, `Taken over (${data.handoffId}), synced ${data.importedTasks?.length || 0} task(s)`));
      await inspect();
      if (typeof refresh === 'function') refresh();
    } catch (e) {
      if (/工作区不干净/.test(e.message)) {
        $('handoffOverwriteBox').hidden = false;
        $('handoffConfirmOverwrite').onclick = () => runPullLan(true);
      }
      setStatus(e.message, true);
    } finally { busy = false; }
  }

  $('handoffPullLan').onclick = () => runPullLan(false);

  $('handoffImportFile').onchange = async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy || !currentProject) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 8192) {
      bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    }
    const base64 = btoa(bin);
    const runImport = async (backupAndOverwrite = false) => {
      busy = true;
      $('handoffOverwriteBox').hidden = true;
      setStatus(bi('正在校验并导入交接包…', 'Verifying and importing bundle…'));
      try {
        const data = await request('/handoff', {
          action: 'import_file',
          projectId: currentProject.id,
          base64,
          backupAndOverwrite
        });
        setStatus(bi(`导入完成（${data.handoffId}），同步 ${data.importedTasks?.length || 0} 条任务`, `Imported (${data.handoffId}), synced ${data.importedTasks?.length || 0} task(s)`));
        await inspect();
        if (typeof refresh === 'function') refresh();
      } catch (err) {
        if (/工作区不干净/.test(err.message)) {
          $('handoffOverwriteBox').hidden = false;
          $('handoffConfirmOverwrite').onclick = () => runImport(true);
        }
        setStatus(err.message, true);
      } finally { busy = false; }
    };
    await runImport(false);
  };

  entry.onclick = () => {
    $('handoffOverwriteBox').hidden = true;
    renderTabs();
    dialog.showModal();
    inspect();
  };

  return project => {
    currentProject = project;
    entry.hidden = !project;
  };
}
