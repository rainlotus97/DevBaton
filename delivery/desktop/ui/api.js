// Unified HTTP/MCP API bridge for standalone desktop workbench and embedded MCP cards.
let rpcSeq = 0;

export async function requestJson(path, data, timeoutMs = 15000) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'X-UIForge-Inbox': '1', 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(data)
  });
  const body = await res.json();
  if (!res.ok) throw Error(body.error || '服务暂不可用');
  return body;
}

export function createWorkflowClient({ standalone, call }) {
  const infoCache = new Map();
  const pending = new Map();

  async function projectInfo(projectId, force = false) {
    if (!projectId) return null;
    if (!force && infoCache.has(projectId)) return infoCache.get(projectId);
    if (!force && pending.has(projectId)) return pending.get(projectId);
    // The roster, home page and project settings can mount together. An old
    // response must never repopulate the cache after a policy change.
    const request = loadInfo(projectId);
    pending.set(projectId,request);
    try {
      const data = await request;
      if (pending.get(projectId) === request) infoCache.set(projectId,data);
      return data;
    } finally {
      if (pending.get(projectId) === request) pending.delete(projectId);
    }
  }

  async function loadInfo(projectId) {
    if (!standalone) return call('workflow', { projectId, action: 'project_info' });
    const res = await fetch('/workflows/' + encodeURIComponent(projectId) + '/project', {
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || '无法连接工作流服务');
    return data;
  }

  async function invoke(projectId, action, input = {}, timeoutMs) {
    if (!projectId) throw Error('缺少项目编号');
    if (!standalone) {
      return call('workflow', { projectId, action, input });
    }
    const info = infoCache.get(projectId) || await projectInfo(projectId);
    const ms = timeoutMs || (['create_brief', 'brief_turn', 'answer_brief'].includes(action) ? 120000 : 30000);
    const res = await fetch('/workflows/' + encodeURIComponent(projectId) + '/mcp', {
      method: 'POST',
      signal: AbortSignal.timeout(ms),
      headers: {
        'Content-Type': 'application/json',
        ...(info?.binding ? { 'X-UIForge-Project': info.binding } : {})
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpcSeq,
        method: 'tools/call',
        params: { name: action, arguments: input }
      })
    });
    const data = await res.json();
    if (!res.ok || data.error || data.result?.isError) {
      throw Error(data.result?.content?.[0]?.text || data.error?.message || data.error || '请求失败');
    }
    return data.result.structuredContent;
  }

  function clearCache(projectId) {
    for (const cache of [infoCache,pending]) {
      if (projectId) cache.delete(projectId);
      else cache.clear();
    }
  }

  async function snapshot(projectId, { includeBriefs = true } = {}) {
    try {
      const binding=await projectInfo(projectId);
      const [info, briefRes, draftRes, runRes] = await Promise.all([
        standalone?invoke(projectId,'project_info').then(details=>({...binding,...details})).catch(()=>binding):binding,
        includeBriefs ? invoke(projectId, 'list_briefs').catch(() => ({ briefs: [] })) : Promise.resolve({ briefs: [] }),
        invoke(projectId, 'list_drafts'),
        invoke(projectId, 'list_runs')
      ]);
      return {
        direct: true,
        info,
        briefs: briefRes.briefs || [],
        drafts: draftRes.drafts || [],
        runs: runRes.runs || []
      };
    } catch {
      const idx = await requestJson('/delivery-index', { projectId });
      if (!Array.isArray(idx.runs) || !Array.isArray(idx.drafts)) throw Error('暂时无法核对草案与运行记录，请刷新重试。');
      return {
        direct: false,
        info: idx,
        briefs: idx.briefs || [],
        drafts: idx.drafts || [],
        runs: idx.runs || []
      };
    }
  }

  return { projectInfo, invoke, clearCache, snapshot };
}

export function downloadBase64File(result) {
  const raw = atob(result.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
  link.download = result.filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export async function copyToClipboard(text) {
  await navigator.clipboard.writeText(text);
}
