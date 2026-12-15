// Bilingual UI dictionary and shared domain labels. Preserves zh-CN default and en toggle.
const LANG_KEY = 'devbaton.lang';

const dict = {
  'zh-CN': {
    'nav.home': '交付工作台',
    'nav.plan': '任务编排',
    'nav.assets': '设计资源',
    'nav.archive': '归档记录',
    'nav.tests': '测试中心',
    'nav.more': '更多',
    'nav.help': '命令指南',
    'nav.models': 'Agent 与模型',
    'nav.bindings': '目录绑定',
    'nav.handoff': '跨设备交接',
    'nav.bin': '回收站',
    'theme.title': '主题',
    'theme.auto': '自动',
    'theme.dark': '深色',
    'theme.light': '浅色',
    'lang.title': '语言',
    'lang.zh': '中文',
    'lang.en': 'English',
    'project.switch': '切换或管理项目',
    'project.pickTitle': '选择工作项目',
    'project.pickHint': '下次打开时自动回到这个项目。',
    'project.search': '搜索项目',
    'project.emptySearch': '没有匹配的项目',
    'project.new': '＋ 新建项目',
    'project.offline': '离线',
    'project.inbox': '独立项目',
    'project.candidate': '仅验证',
    'project.connected': '已接入执行器',
    'project.local': '仅本地交付',
    'project.delivery': 'GitHub Draft PR',
    'project.demo': '本地演练',
    'home.title': '交付工作台',
    'home.new': '＋ 新建',
    'home.newTask': '新建任务',
    'home.newBrief': '从需求开始',
    'home.connectRepo': '接入本地仓库',
    'home.offline': '执行服务离线，请启动项目后刷新。',
    'home.refresh': '刷新',
    'home.emptyTitle': '还没有交付任务',
    'home.emptyInbox': '可直接创建单任务、整理需求，或导入 SVG 设计稿。接入本地 Git 仓库后可启用基线与自动化验证。',
    'home.emptyRepo': '当前仓库已就绪。可从需求开始拆分任务，或创建单任务交接给当前对话。',
    'home.importSvg': '导入 SVG 设计稿',
    'home.tabDrafts': '交付草案',
    'home.tabTickets': '单任务看板',
    'home.tabCases': '验收用例',
    'home.allRecords': '全部记录 →',
    'home.envTitle': '仓库与执行环境',
    'home.configModels': '配置',
    'home.focusRun': '当前焦点交付',
    'home.viewRun': '查看运行 →',
    'home.goAccept': '去验收 →',
    'home.handleBlock': '处理阻塞 →',
    'plan.title': '任务编排',
    'plan.newDraft': '＋ 新建草案',
    'plan.newBrief': '＋ 新需求讨论',
    'plan.groupBriefs': '需求讨论',
    'plan.groupDrafts': '交付草案与运行',
    'plan.groupTickets': '待编排单任务',
    'plan.archived': '已归档',
    'plan.emptyTitle': '还没有需求讨论或交付草案',
    'plan.emptyHint': '从左侧发起一次需求讨论，或直接手动创建空白草案；若有单任务，也可以勾选后复制编排指令给当前对话。',
    'plan.startDiscuss': '发起需求讨论',
    'plan.createManual': '手动创建空白草案',
    'plan.noDraftTitle': '未命名草案',
    'tests.title': '测试中心',
    'tests.exportUi': '导出 UI 测试代码',
    'tests.exportBlank': '导出空白用例 (.xlsx)',
    'tests.exportResults': '导出含结果 (.xlsx)',
    'tests.runHead': '运行当前提交测试',
    'tests.empty': '当前项目暂无可执行的草案用例。请先在「任务编排」保存草案，或创建一个单任务。',
    'tests.recentRuns': '最近验证记录',
    'assets.title': '设计资源',
    'assets.openStudio': 'SVG 加工台 ↗',
    'assets.importSvg': '＋ 导入 SVG',
    'archive.title': '归档记录',
    'archive.all': '全部记录',
    'archive.tickets': '单任务记录',
    'archive.runs': '已交付运行',
    'archive.searchPlaceholder': '搜索标题、编号或摘要',
    'archive.empty': '暂无匹配的归档记录',
    'archive.selectPrompt': '从左侧选择一条任务或运行记录查看详情、历史反馈与证据。',
    'common.loading': '读取中…',
    'common.save': '保存',
    'common.saved': '已保存',
    'common.cancel': '取消',
    'common.close': '关闭',
    'common.copy': '复制',
    'common.copied': '已复制',
    'common.delete': '删除',
    'common.refresh': '刷新'
  },
  en: {
    'nav.home': 'Workspace',
    'nav.plan': 'Planning',
    'nav.assets': 'Assets',
    'nav.archive': 'Archive',
    'nav.tests': 'Tests',
    'nav.more': 'More',
    'nav.help': 'Commands',
    'nav.models': 'Agents & Models',
    'nav.bindings': 'Folder Bindings',
    'nav.handoff': 'Device Handoff',
    'nav.bin': 'Trash',
    'theme.title': 'Theme',
    'theme.auto': 'Auto',
    'theme.dark': 'Dark',
    'theme.light': 'Light',
    'lang.title': 'Language',
    'lang.zh': '中文',
    'lang.en': 'English',
    'project.switch': 'Switch or manage project',
    'project.pickTitle': 'Choose Project',
    'project.pickHint': 'Automatically returns to this project next time.',
    'project.search': 'Search projects',
    'project.emptySearch': 'No matching projects',
    'project.new': '+ New Project',
    'project.offline': 'Offline',
    'project.inbox': 'Standalone',
    'project.candidate': 'Verify only',
    'project.connected': 'Runner connected',
    'project.local': 'Local delivery',
    'project.delivery': 'GitHub Draft PR',
    'project.demo': 'Local demo',
    'home.title': 'Workspace',
    'home.new': '+ New',
    'home.newTask': 'New Task',
    'home.newBrief': 'Start from Brief',
    'home.connectRepo': 'Connect Git Repo',
    'home.offline': 'Runner service offline. Start the project and refresh.',
    'home.refresh': 'Refresh',
    'home.emptyTitle': 'No delivery tasks yet',
    'home.emptyInbox': 'Create a single task, compose a brief, or import SVGs. Connect a local Git repo to enable baselines and automated checks.',
    'home.emptyRepo': 'Repository is ready. Start a brief to plan tasks, or create a single task for this chat.',
    'home.importSvg': 'Import SVG',
    'home.tabDrafts': 'Drafts & Runs',
    'home.tabTickets': 'Tickets',
    'home.tabCases': 'Test Cases',
    'home.allRecords': 'All records →',
    'home.envTitle': 'Repository & Execution',
    'home.configModels': 'Configure',
    'home.focusRun': 'Active Delivery',
    'home.viewRun': 'View run →',
    'home.goAccept': 'Accept →',
    'home.handleBlock': 'Resolve block →',
    'plan.title': 'Task Planning',
    'plan.newDraft': '+ New Draft',
    'plan.newBrief': '+ New Brief',
    'plan.groupBriefs': 'Briefs',
    'plan.groupDrafts': 'Drafts & Runs',
    'plan.groupTickets': 'Unplanned Tickets',
    'plan.archived': 'Archived',
    'plan.emptyTitle': 'No briefs or drafts yet',
    'plan.emptyHint': 'Start a requirements discussion from the left, or create a manual draft. You can also select standalone tickets to copy a planning prompt.',
    'plan.startDiscuss': 'Start Brief Discussion',
    'plan.createManual': 'Create Blank Draft',
    'plan.noDraftTitle': 'Untitled Draft',
    'tests.title': 'Test Center',
    'tests.exportUi': 'Export UI Tests',
    'tests.exportBlank': 'Export Blank (.xlsx)',
    'tests.exportResults': 'Export Results (.xlsx)',
    'tests.runHead': 'Run HEAD Tests',
    'tests.empty': 'No saved draft cases in this project yet. Save a draft in Planning or create a single task first.',
    'tests.recentRuns': 'Recent Verification Runs',
    'assets.title': 'Design Assets',
    'assets.openStudio': 'SVG Studio ↗',
    'assets.importSvg': '+ Import SVG',
    'archive.title': 'Archive & Records',
    'archive.all': 'All Records',
    'archive.tickets': 'Tickets',
    'archive.runs': 'Delivered Runs',
    'archive.searchPlaceholder': 'Search title, ID or summary',
    'archive.empty': 'No matching archive records',
    'archive.selectPrompt': 'Select a ticket or run on the left to inspect details, history and evidence.',
    'common.loading': 'Loading…',
    'common.save': 'Save',
    'common.saved': 'Saved',
    'common.cancel': 'Cancel',
    'common.close': 'Close',
    'common.copy': 'Copy',
    'common.copied': 'Copied',
    'common.delete': 'Delete',
    'common.refresh': 'Refresh'
  }
};

export function getLang() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch {}
  return document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
}

export function setLang(lang) {
  const next = lang === 'en' ? 'en' : 'zh-CN';
  document.documentElement.lang = next;
  try { localStorage.setItem(LANG_KEY, next); } catch {}
  return next;
}

export function isEn() {
  return getLang() === 'en';
}

export function t(key, fallback) {
  const lang = getLang();
  return dict[lang]?.[key] ?? dict['zh-CN']?.[key] ?? fallback ?? key;
}

export function bi(zh, en) {
  return getLang() === 'en' ? en : zh;
}

export function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  });
}

export function formatStamp(createdAt, updatedAt) {
  const created = createdAt ? bi('创建 ', 'Created ') + formatDate(createdAt) : '';
  const updated = updatedAt && createdAt && updatedAt !== createdAt ? bi('更新 ', 'Updated ') + formatDate(updatedAt) : '';
  return [created, updated].filter(Boolean).join(' · ');
}

export function fmtTokens(n) {
  return n >= 1000000 ? (n / 1000000).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n || 0);
}

export function labelProgress(status) {
  const map = {
    open: ['待处理', 'Open'],
    doing: ['进行中', 'In Progress'],
    verify: ['待验收', 'Verify'],
    done: ['已完成', 'Done']
  };
  const pair = map[status];
  return pair ? bi(pair[0], pair[1]) : status;
}

export function labelPhase(phase) {
  const map = {
    manual: ['人工验收中', 'Manual Acceptance'],
    preflight: ['基线检查', 'Preflight'],
    develop: ['开发中', 'Developing'],
    integrate: ['集成中', 'Integrating'],
    test: ['测试中', 'Testing'],
    review: ['评审中', 'Reviewing'],
    awaiting_acceptance: ['待人工验收', 'Awaiting Acceptance'],
    publish: ['发布中', 'Publishing'],
    complete: ['已交付', 'Delivered']
  };
  const pair = map[phase];
  return pair ? bi(pair[0], pair[1]) : (phase || '');
}

export function labelDeliveryStatus(status) {
  const map = {
    DRAFTING: ['规划中', 'Drafting'],
    PENDING: ['待排期', 'Pending'],
    SCHEDULED: ['已预约', 'Scheduled'],
    IN_PROGRESS: ['执行中', 'Running'],
    PAUSED: ['已暂停', 'Paused'],
    AWAITING_ACCEPTANCE: ['待验收', 'Awaiting Acceptance'],
    DONE: ['已交付', 'Delivered'],
    ARCHIVED: ['已归档', 'Archived']
  };
  const pair = map[status];
  return pair ? bi(pair[0], pair[1]) : status;
}

export function labelUnitState(state) {
  const map = {
    PASS: ['通过', 'Pass'],
    FAIL: ['失败', 'Fail'],
    BLOCK: ['阻塞', 'Block'],
    REVIEW: ['待确认', 'Review'],
    NOT_RUN: ['未执行', 'Not Run'],
    UNAVAILABLE: ['不可用', 'Unavailable'],
    CANCELED: ['已停止', 'Canceled'],
    READY: ['就绪', 'Ready'],
    RUNNING: ['运行中', 'Running'],
    HELD: ['待接管', 'Held'],
    STOPPING: ['停止中', 'Stopping'],
    QUEUED: ['待派发', 'Queued']
  };
  const pair = map[state];
  return pair ? bi(pair[0], pair[1]) : state;
}

export function labelCheck(name, projectInfo) {
  if (projectInfo?.platform === 'arkui') {
    const mode = projectInfo.checkModes?.[name];
    if (mode === 'arkui-build') return bi('HAP 构建', 'HAP Build');
    if (projectInfo.nativeCaseChecks?.includes(name) || (mode === 'arkui' && name === 'functional')) {
      return bi('设备页面测试', 'Device UI Test');
    }
  }
  const map = {
    standards: ['代码规范', 'Standards'],
    performance: ['性能', 'Performance'],
    memory: ['内存', 'Memory'],
    quality: ['质量检查', 'Quality'],
    implement: ['开发', 'Implement'],
    build: ['构建与测试', 'Build & Test'],
    functional: ['功能验证', 'Functional'],
    visual: ['视觉比对', 'Visual Diff'],
    qa: ['独立测试', 'QA'],
    review: ['代码评审', 'Review']
  };
  const pair = map[name];
  return pair ? bi(pair[0], pair[1]) : name;
}

export function runDisplayStatus(run) {
  if (!run) return '';
  if (run.phase === 'manual') return bi('人工验收中', 'Manual Acceptance');
  if (run.decision?.action === 'closed' || run.closed) return bi('已终止归档', 'Closed');
  if (run.decision?.manual || run.manualAccepted) return bi('已人工归档', 'Manually Accepted');
  if (run.paused) {
    if (run.hold?.code === 'QUOTA' || run.reason === 'QUOTA') return bi('额度不足', 'Quota Exceeded');
    if (run.hold?.code === 'DEVICE_UNAVAILABLE' || run.reason === 'DEVICE_UNAVAILABLE') return bi('设备不可用', 'Device Unavailable');
    if (run.testOnly && run.canRetest) return bi('检查未通过', 'Checks Failed');
    return bi('已暂停 · ', 'Paused · ') + labelPhase(run.phase);
  }
  if (run.waiting?.manual?.length) return bi('等待放行', 'Waiting Release');
  if (run.waiting?.scheduled?.length) return bi('等待预约时间', 'Scheduled');
  return labelPhase(run.phase) || bi('运行中', 'Running');
}

export function classifyDeliveryStatus(draft, run) {
  if (run && (run.phase !== 'complete' || !draft || run.draftVersion === draft.version)) {
    if (run.deliveryStatus) return run.deliveryStatus;
    if (run.phase === 'complete') return (run.closed || run.manualAccepted) ? 'ARCHIVED' : 'DONE';
    if (run.phase === 'awaiting_acceptance' || run.phase === 'manual') return 'AWAITING_ACCEPTANCE';
    if (run.paused || run.reason || run.waiting?.manual?.length) return 'PAUSED';
    if (run.waiting?.scheduled?.length) return 'SCHEDULED';
    return 'IN_PROGRESS';
  }
  return draft ? 'PENDING' : 'DRAFTING';
}

export function applyStaticLabels(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const key = el.dataset.i18n;
    const text = t(key);
    const labelNode = el.querySelector('[data-i18n-text]');
    if (labelNode) labelNode.textContent = text;
    else el.textContent = text;
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
  }
}
