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
      unsupported.textContent = data?.reason || '当前项目暂不支持跨设备交接';
      unsupported.hidden = false;
      body.hidden = true;
      return;
    }

    unsupported.hidden = true;
    body.hidden = false;
    const r = data.repo;
    summary.textContent = `${r.branch} · ${r.originIdentity} · ${r.clean ? '工作区干净' : `${r.dirtyCount} 项未提交改动`}`;

    const lanBox = $('handoffLanResult');
    if (data.activeLan) {
      lanBox.hidden = false;
      $('handoffLanCode').textContent = data.activeLan.code;
      $('handoffLanUrls').replaceChildren(
        ...data.activeLan.urls.map(u => {
          const row = element('div', '', 'handoffUrlRow');
          const codeEl = element('code', u);
          const copyBtn = element('button', '复制', 'subtle');
          copyBtn.type = 'button';
          copyBtn.onclick = () => navigator.clipboard?.writeText(u).then(() => setStatus('已复制局域网地址'));
          row.append(codeEl, copyBtn);
          return row;
        })
      );
      $('handoffLanExpire').textContent = '一次性有效，过期时间：' + new Date(data.activeLan.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    } else {
      lanBox.hidden = true;
    }

    const hist = $('handoffHistory');
    const rows = [
      ...(data.history?.exports || []).map(x => ({ ...x, dir: '交出', at: x.updatedAt || x.createdAt })),
      ...(data.history?.imports || []).map(x => ({ ...x, dir: '接手', at: x.importedAt }))
    ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8);

    hist.replaceChildren();
    if (!rows.length) {
      hist.append(element('small', '暂无交接记录'));
      return;
    }
    for (const row of rows) {
      const item = element('div', '', 'handoffHistRow');
      const title = element('span', `${row.dir} · ${row.branch} · ${row.handoffId}`);
      const meta = element('small', `${row.mode === 'completed' ? '已完成' : '接力中'}${row.status === 'handed_off' ? ' · 对端已接手' : ''}`);
      item.append(title, meta);
      if (row.dir === '接手') {
        const rb = element('button', '回滚', 'subtle');
        rb.type = 'button';
        rb.onclick = async () => {
          if (busy) return;
          busy = true;
          setStatus('正在回滚…');
          try {
            await request('/handoff', { action: 'rollback', projectId: currentProject.id, handoffId: row.handoffId });
            setStatus(`已回滚至 ${row.handoffId} 导入前状态`);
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
    setStatus('正在检查仓库状态…');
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
    setStatus('正在开启局域网交接通道…');
    try {
      const data = await request('/handoff', {
        action: 'share_lan',
        projectId: currentProject.id,
        mode: $('handoffMode').value,
        note: $('handoffNote').value.trim(),
        allowSensitive: $('handoffAllowSensitive').checked
      });
      renderState({ ...lastState, activeLan: data.activeLan, history: data.history });
      setStatus('已开启局域网接力，请在另一台设备输入地址与 6 位配对码');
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
      setStatus('已关闭局域网交接通道');
    } catch (e) {
      setStatus(e.message, true);
    } finally { busy = false; }
  };

  $('handoffExportFile').onclick = async () => {
    if (busy || !currentProject) return;
    busy = true;
    setStatus('正在打包代码与任务状态…');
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
      setStatus(`已导出交接包 ${data.handoffId}`);
    } catch (e) {
      setStatus(e.message, true);
    } finally { busy = false; }
  };

  async function runPullLan(backupAndOverwrite = false) {
    if (busy || !currentProject) return;
    const url = $('handoffPeerUrl').value.trim();
    const code = $('handoffPeerCode').value.trim();
    if (!url || !code) return setStatus('请输入对端局域网地址和 6 位配对码', true);
    busy = true;
    $('handoffOverwriteBox').hidden = true;
    setStatus('正在校验并拉取代码与任务…');
    try {
      const data = await request('/handoff', {
        action: 'pull_lan',
        projectId: currentProject.id,
        url,
        code,
        backupAndOverwrite
      });
      setStatus(`接手完成（${data.handoffId}），同步 ${data.importedTasks?.length || 0} 条任务`);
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
      setStatus('正在校验并导入交接包…');
      try {
        const data = await request('/handoff', {
          action: 'import_file',
          projectId: currentProject.id,
          base64,
          backupAndOverwrite
        });
        setStatus(`导入完成（${data.handoffId}），同步 ${data.importedTasks?.length || 0} 条任务`);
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
    entry.hidden = !(project && project.online && project.profile !== 'inbox');
  };
}
