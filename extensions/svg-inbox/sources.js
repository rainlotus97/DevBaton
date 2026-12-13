// Only sanitized, local matching keys are shared with the collection window.
const InboxSource = (() => {
  function inspect({ url, title = '' } = {}) {
    const empty = { site: '', label: '', prefix: '', stable: false };
    let page;
    try { page = new URL(url); } catch { return empty; }
    if (!['http:', 'https:'].includes(page.protocol) || page.username || page.password || page.hostname.includes('*')) return empty;
    const host = page.hostname;
    const figma = !page.port && ['figma.com', 'www.figma.com'].includes(host);
    const master = !page.port && ['mastergo.com', 'www.mastergo.com'].includes(host);
    const site = figma ? 'Figma' : master ? 'MasterGo' : host;
    let prefix = page.origin + page.pathname.replace(/\/+$/, '');
    let file;
    if (figma) {
      file = /^\/(?:design|file|board|proto|slides|make)\/([\w-]+)(?:\/|$)/i.exec(page.pathname)?.[1];
      if (file) prefix = 'https://www.figma.com/design/' + file;
    }
    if (master) {
      const fragment = page.hash.slice(1).replace(/^!/, '');
      const [route, query] = fragment.split('?');
      const pathKey = path => /^\/?(?:file|design|proto|board)\/([\w-]+)(?:\/|$)/i.exec(path)?.[1];
      const queryKey = params => {
        for (const key of ['fileId', 'file_id', 'file-id']) {
          const id = params.get(key);
          if (id && /^[\w-]{1,160}$/.test(id)) return id;
        }
      };
      file = pathKey(page.pathname) || pathKey(route) || queryKey(page.searchParams) ||
        queryKey(new URLSearchParams(query ?? fragment));
      if (file) prefix = 'https://mastergo.com/file/' + file;
    }
    // A host, app root, or generic file browser must never become a catch-all rule.
    const path = new URL(prefix).pathname;
    if (prefix.length > 1024 || path.includes('*') || /^\/(?:app|home|file|files|design|board|proto|editor|view|share|team|projects?|index\.html?)?$/i.test(path) ||
        ((figma || master) && !file)) prefix = '';
    const cleaned = title.split(/[?#]/)[0].replace(/\s*[–—|·-]\s*(?:Figma|MasterGo)(?:\s.*)?$/i, '').trim();
    const label = (/^https?:\/\//i.test(cleaned) ? '' : cleaned).slice(0, 80);
    return { site, label, prefix, stable: !!(file && prefix) };
  }

  function match(prefix, rules) {
    if (!prefix) return;
    return rules.filter(rule => rule.prefix && (prefix === rule.prefix || prefix.startsWith(rule.prefix + '/')))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  }

  function validPrefix(input) {
    const { prefix } = inspect({ url: input.trim() });
    if (!prefix) throw new Error('请输入具体文件或目录地址，不能只填域名、首页或通配符。');
    return prefix;
  }
  return { inspect, match, validPrefix };
})();
if (typeof module !== 'undefined') module.exports = InboxSource;
