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
    'project.start': '创建第一个项目',
    'project.startHint': '将需求、设计稿和验收记录保存在一个项目里。',
    'dlg.projectExample': '例如，设备监控台',
    'project.pickHint': '项目选择仅在当前页面生效，可随时切换。',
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
    'home.factory': '软件工厂',
    'home.factoryPreview': '先体验软件工厂',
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
    'common.refresh': '刷新',
    'dlg.pickProject': '切换项目',
    'dlg.deleteProject': '删除项目',
    'dlg.moveTrash': '移入回收站',
    'dlg.trash': '回收站',
    'dlg.newProject': '新建项目',
    'dlg.newProjectDesc': '先在本地整理需求和设计稿，稍后可接入代码仓库。',
    'dlg.newProjectName': '项目名称',
    'dlg.createProject': '创建项目',
    'dlg.importSvg': '导入 SVG',
    'dlg.svgName': '名称',
    'dlg.svgGroup': '收集组',
    'dlg.svgNamePh': '如：登录页',
    'dlg.svgGroupPh': '未分组',
    'dlg.svgInputPh': '粘贴 SVG 源码或选择本地文件',
    'dlg.saveProject': '保存到项目',
    'dlg.commands': '命令 / Commands',
    'dlg.commandSearchPh': '搜索名称或用途 / Search commands',
    'dlg.commandTip': '点击复制到当前会话 / Click to copy for your agent',
    'dlg.bindings': '目录绑定',
    'dlg.bindingsDesc': '从已关联的目录打开对话即可进入项目，无需重复配置。',
    'dlg.dirLabel': '本机目录',
    'dlg.dirPh': '输入本机绝对路径',
    'dlg.bindProject': '绑定项目',
    'dlg.onboardRepo': '接入为执行项目',
    'dlg.saveBinding': '保存绑定',
    'dlg.boundDirs': '已绑定目录',
    'dlg.tasks': '任务记录',
    'dlg.backList': '← 列表',
    'dlg.taskSearchPh': '任务标题或编号',
    'dlg.allStatus': '全部状态',
    'dlg.copyPrompt': '复制指令',
    'dlg.deliverChat': '交给当前对话 ↗',
    'dlg.feedbackTitle': '反馈与验收',
    'dlg.feedbackPh': '补充反馈、进度或验收结果',
    'dlg.saveProgress': '保存进度',
    'dlg.historyTitle': '变更记录',
    'dlg.uiKit': '导出 UI 测试',
    'dlg.uiKitDesc': '选择输出平台，核对带入的用例或打开文件。生成代码不会运行测试。',
    'dlg.caseJson': '高级 · 编辑用例 JSON',
    'dlg.loadTemplate': '载入格式模板',
    'dlg.openFile': '打开文件',
    'dlg.copyTests': '复制内容',
    'dlg.downloadTests': '下载文件',
    'dlg.generatePreview': '生成预览',
    'dlg.models': 'Agent 与模型',
    'dlg.modelsReload': '重新读取项目配置',
    'dlg.loginHelp': '登录与第三方接口',
    'dlg.loginDetail': '在终端完成授权。Codex 和 Claude 可读取各自 CLI 的 API 配置，AGY 只使用官方客户端。模型目录仅用于选择，实际调用请查看任务记录。',
    'dlg.modelsCatalogHint': '在对应执行器旁选择「获取模型」',
    'dlg.modelsCallLabel': '模型调用',
    'dlg.modelsUnverified': '未验证',
    'dlg.modelsScope': '仅影响新 CLI 任务。未设备用或全部不可用时等待接管。',
    'dlg.modelsRole': '角色',
    'dlg.modelsAgent': '执行器',
    'dlg.modelsModel': '模型',
    'dlg.modelsEffort': '推理强度',
    'dlg.modelsPlanner': '主 Agent · 规划',
    'dlg.modelsDev': '开发',
    'dlg.modelsQa': '测试',
    'dlg.modelsReview': '评审',
    'dlg.modelsReset': '恢复默认',
    'dlg.modelsDefaultPh': 'CLI 默认',
    'dlg.handoff': '跨设备交接',
    'dlg.handoffRefresh': '刷新仓库状态',
    'dlg.handoffSend': '交出任务与代码',
    'dlg.handoffReceive': '接手任务与代码',
    'dlg.handoffState': '交接状态',
    'dlg.handoffInProgress': '活干一半 · 接力继续',
    'dlg.handoffCompleted': '活干完了 · 待收尾',
    'dlg.handoffNotePh': '交接备注（选填，例如当前卡点或下一步建议）',
    'dlg.handoffAllowSens': '包含未忽略的敏感文件（如 .env）',
    'dlg.handoffShareLan': '开启局域网接力',
    'dlg.handoffExportZip': '导出交接包 (.zip)',
    'dlg.handoffPairCode': '6 位配对码',
    'dlg.handoffStopLan': '关闭通道',
    'dlg.handoffPeerUrl': '发送端局域网地址',
    'dlg.handoffPeerUrlPh': '例如 http://192.168.1.20:54321',
    'dlg.handoffPeerCode': '6 位配对码',
    'dlg.handoffPeerCodePh': '输入 6 位数字',
    'dlg.handoffPullLan': '从局域网拉取并接手',
    'dlg.handoffImportZip': '从 .zip 文件导入',
    'dlg.handoffOverwriteWarn': '当前工作区有未提交修改。你可以先清理后再接手，或先自动创建本地备份再覆盖：',
    'dlg.handoffOverwriteBtn': '备份当前修改并覆盖',
    'dlg.handoffRecent': '最近交接记录',
    'dlg.zoomPrev': '上一张',
    'dlg.zoomScale': '放大',
    'dlg.zoomNext': '下一张',
    'dlg.groupPrompt': '选择现有收集组或输入新组名',
    'dlg.renamePrompt': '设计稿名称',
    'dlg.removeWarn': '仅从当前项目收集箱移除。已引用的设计快照会保留。',
    'board.runs': '执行与证据 →'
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
    'project.start': 'Create your first project',
    'project.startHint': 'Keep briefs, designs and acceptance records in one project.',
    'dlg.projectExample': 'e.g. Device dashboard',
    'project.pickHint': 'Your selection applies to this page. Switch at any time.',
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
    'home.factory': 'Software factory',
    'home.factoryPreview': 'Try the software factory',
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
    'common.refresh': 'Refresh',
    'dlg.pickProject': 'Switch Project',
    'dlg.deleteProject': 'Delete Project',
    'dlg.moveTrash': 'Move to Trash',
    'dlg.trash': 'Trash',
    'dlg.newProject': 'New Project',
    'dlg.newProjectDesc': 'Track tasks, collect designs, and record acceptance directly without a code repository.',
    'dlg.newProjectName': 'Project name',
    'dlg.createProject': 'Create Project',
    'dlg.importSvg': 'Import SVG',
    'dlg.svgName': 'Name',
    'dlg.svgGroup': 'Collection',
    'dlg.svgNamePh': 'e.g. Login Page',
    'dlg.svgGroupPh': 'Ungrouped',
    'dlg.svgInputPh': 'Paste SVG source or choose a local file',
    'dlg.saveProject': 'Save to Project',
    'dlg.commands': 'Commands',
    'dlg.commandSearchPh': 'Search commands or descriptions',
    'dlg.commandTip': 'Click to copy for your agent',
    'dlg.bindings': 'Folder Bindings',
    'dlg.bindingsDesc': 'Open a chat in a linked folder to use its project. No further setup is needed.',
    'dlg.dirLabel': 'Local directory',
    'dlg.dirPh': 'Enter an absolute local path',
    'dlg.bindProject': 'Bind project',
    'dlg.onboardRepo': 'Connect Git Repo',
    'dlg.saveBinding': 'Save Binding',
    'dlg.boundDirs': 'Bound directories',
    'dlg.tasks': 'Task Records',
    'dlg.backList': '← List',
    'dlg.taskSearchPh': 'Task title or ID',
    'dlg.allStatus': 'All Statuses',
    'dlg.copyPrompt': 'Copy Prompt',
    'dlg.deliverChat': 'Send to Chat ↗',
    'dlg.feedbackTitle': 'Feedback & Acceptance',
    'dlg.feedbackPh': 'Add feedback, progress, or acceptance notes',
    'dlg.saveProgress': 'Save Progress',
    'dlg.historyTitle': 'History',
    'dlg.uiKit': 'Export UI Tests',
    'dlg.uiKitDesc': 'Provide control IDs and assertions to export multiple formats. Exporting does not execute tests.',
    'dlg.caseJson': 'Case JSON',
    'dlg.loadTemplate': 'Load Template',
    'dlg.openFile': 'Open File',
    'dlg.copyTests': 'Copy Output',
    'dlg.downloadTests': 'Download File',
    'dlg.generatePreview': 'Generate Preview',
    'dlg.models': 'Agents & Models',
    'dlg.modelsReload': 'Reload project config',
    'dlg.loginHelp': 'Sign-in and custom endpoints',
    'dlg.loginDetail': 'Sign in from a terminal. Codex and Claude use their own CLI API settings. AGY uses the official CLI only. Check task history for actual execution results.',
    'dlg.modelsCatalogHint': 'Choose Discover for each CLI',
    'dlg.modelsCallLabel': 'Model check',
    'dlg.modelsUnverified': 'Unverified',
    'dlg.modelsScope': 'Applies to future CLI runs only. Waits for takeover if no fallback is available.',
    'dlg.modelsRole': 'Role',
    'dlg.modelsAgent': 'Provider',
    'dlg.modelsModel': 'Model',
    'dlg.modelsEffort': 'Effort',
    'dlg.modelsPlanner': 'Lead · Planner',
    'dlg.modelsDev': 'Developer',
    'dlg.modelsQa': 'QA',
    'dlg.modelsReview': 'Review',
    'dlg.modelsReset': 'Reset Defaults',
    'dlg.modelsDefaultPh': 'CLI default',
    'dlg.handoff': 'Device Handoff',
    'dlg.handoffRefresh': 'Refresh repository status',
    'dlg.handoffSend': 'Hand Off Task & Code',
    'dlg.handoffReceive': 'Take Over Task & Code',
    'dlg.handoffState': 'Handoff status',
    'dlg.handoffInProgress': 'In progress · Relay',
    'dlg.handoffCompleted': 'Completed · Wrap up',
    'dlg.handoffNotePh': 'Handoff notes (optional, e.g. blocker or next step)',
    'dlg.handoffAllowSens': 'Include unignored sensitive files (e.g. .env)',
    'dlg.handoffShareLan': 'Start LAN Relay',
    'dlg.handoffExportZip': 'Export Bundle (.zip)',
    'dlg.handoffPairCode': '6-digit code',
    'dlg.handoffStopLan': 'Close Relay',
    'dlg.handoffPeerUrl': 'Sender LAN URL',
    'dlg.handoffPeerUrlPh': 'e.g. http://192.168.1.20:54321',
    'dlg.handoffPeerCode': '6-digit code',
    'dlg.handoffPeerCodePh': 'Enter 6 digits',
    'dlg.handoffPullLan': 'Pull from LAN & Take Over',
    'dlg.handoffImportZip': 'Import from .zip',
    'dlg.handoffOverwriteWarn': 'Working tree has uncommitted changes. Clean up first or create a local backup before overwriting:',
    'dlg.handoffOverwriteBtn': 'Backup & Overwrite',
    'dlg.handoffRecent': 'Recent handoffs',
    'dlg.zoomPrev': 'Previous',
    'dlg.zoomScale': 'Zoom',
    'dlg.zoomNext': 'Next',
    'dlg.groupPrompt': 'Choose an existing collection or type a new name',
    'dlg.renamePrompt': 'Design name',
    'dlg.removeWarn': 'Removes only from this project inbox. Pinned snapshots remain intact.',
    'board.runs': 'Runs & Evidence →'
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
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('devbaton:langchange'));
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
    SIMULATION: ['演练快照', 'Simulation'],
    DRAFTING: ['规划中', 'Drafting'],
    PENDING: ['待排期', 'Pending'],
    SCHEDULED: ['已预约', 'Scheduled'],
    WAITING_CANDIDATE: ['待提交候选', 'Awaiting candidate'],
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
  if (run?.simulation) return labelDeliveryStatus('SIMULATION');
  if (!run) return '';
  if (run.phase === 'manual' && run.deliveryStatus==='PAUSED') return bi('待检查','Checks required');
  if (run.phase === 'manual') return bi('人工验收中', 'Manual Acceptance');
  if (run.decision?.action === 'closed' || run.closed) return bi('已终止归档', 'Closed');
  if (run.decision?.manual || run.manualAccepted) return bi('已人工归档', 'Manually Accepted');
  if (run.paused) {
    if (run.hold?.code === 'QUOTA' || run.reason === 'QUOTA') return bi('额度不足', 'Quota Exceeded');
    if (run.hold?.code === 'DEVICE_UNAVAILABLE' || run.reason === 'DEVICE_UNAVAILABLE') return bi('设备不可用', 'Device Unavailable');
    if (run.testOnly && run.canRetest) return bi('检查未通过', 'Checks Failed');
    return bi('已暂停 · ', 'Paused · ') + labelPhase(run.phase);
  }
  if (run.phase === 'complete' && (run.testOnly || run.profile === 'candidate')) {
    return bi('检查已完成', 'Checks completed');
  }
  if (run.waiting?.manual?.length) return bi('等待放行', 'Waiting Release');
  if (run.waiting?.scheduled?.length) return bi('等待预约时间', 'Scheduled');
  if(classifyDeliveryStatus(null,run)==='WAITING_CANDIDATE')return labelDeliveryStatus('WAITING_CANDIDATE');
  return labelPhase(run.phase) || bi('运行中', 'Running');
}

export function classifyDeliveryStatus(draft, run) {
  if (run?.simulation || draft?.simulation) return 'SIMULATION';
  if (run && (run.phase !== 'complete' || !draft || run.draftVersion === draft.version)) {
    if (run.waitingForCandidate) return 'WAITING_CANDIDATE';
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
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  }
}
