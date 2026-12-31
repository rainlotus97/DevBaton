export type BadgeTone =
  | 'blue'
  | 'purple'
  | 'amber'
  | 'teal'
  | 'sky'
  | 'pink'
  | 'green'
  | 'red'
  | 'neutral';

export type PipelineStageKey =
  | 'plan'
  | 'develop'
  | 'integrate'
  | 'visual'
  | 'api'
  | 'quality'
  | 'test'
  | 'review'
  | 'release';

export type StageState = 'passed' | 'current' | 'blocked' | 'failed' | 'pending';

export interface PipelineStage {
  checks?: string[];
  key: PipelineStageKey;
  label: string;
  sublabel: string;
  state: StageState;
  tone: BadgeTone;
  icon: 'draft' | 'code' | 'shield' | 'screen' | 'eye' | 'branch' | 'check';
  col: number;
  row: number;
  rowSpan?: number;
}

export interface Project {
  id: string;
  label: string;
  profile: 'inbox' | 'local' | 'delivery' | 'candidate' | string;
  online: boolean;
  example?: boolean;
  preview?: boolean;
  platform?: string;
}

export interface ProjectPolicy {
  concurrency?: number;
  maxAttempts?: number;
  maxRepairs?: number;
  maxMinutes?: number;
  fallbackAgents?: string[];
}

export type RoleModels = Partial<Record<'planner'|'developer'|'qa'|'review', {
  provider:string; model:string; effort:string; binding?:'cli'; multiFile?:boolean;
}>>;
export interface ProjectInfo {
  readOnly?: boolean;
  piLeadModel?:string;
  needsLeadChoice?:boolean;
  hasCaseLibrary?: boolean;
  modelRoles?: RoleModels;
  modelModes?: Record<string,string>;
  execution?: string;
  workflowVersion?: number;
  supportsSession?: boolean;
  project?: string;
  label?: string;
  profile?: string;
  platform?: string;
  baseSha?: string;
  binding?: string;
  hasPlanning?: boolean;
  simulatedPR?: boolean;
  git?: {
    preferredPushProtocol?: 'ssh' | 'https';
    branch?: string;
    remote?: string;
    repository?: string;
    provider?: string;
    target?: string;
    prMode?: string;
    mergeMethod?: string;
    branchTemplate?: string;
    autoDraftPR?: boolean;
    autoMerge?: boolean;
  };
  defaultAgent?: string;
  plannerAgent?: string;
  qaAgent?: string;
  reviewAgent?: string;
  testDevAgent?: string;
  developmentAgents?: string[];
  qaAgents?: string[];
  reviewAgents?: string[];
  requiredChecks?: string[];
  qualityChecks?: string[];
  testChecks?: string[];
  caseChecks?: string[];
  nativeCaseChecks?: string[];
  checkModes?: Record<string, string>;
  policy?: ProjectPolicy;
  concurrency?: number;
  planningRules?: string;
  agents?: Record<string, unknown> | string[];
}

export interface BriefSummary {
  id: string;
  title?: string;
  planTitle?: string;
  version?: number;
  proposed?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type PlannerTool={id:string;name:string;status:string};
export interface BriefMessage {
  tools?:PlannerTool[];
  usage?:{tokens?:{input:number;output:number;cacheRead?:number};model?:string};
  role: 'user' | 'assistant' | string;
  agent?: string;
  text?: string;
  at?: string;
}

export interface BriefSource {
  id?: string;
  name?: string;
  type?: string;
  kind?: string;
}

export interface BriefDetail {
  sourceWarning?:string;
  sourceCards?:Record<string,import('./components/DeliveryContext').SourceCard>;
  busy?:string;
  error?:string;
  errorTools?:PlannerTool[];
  testCoverage?:import('./components/DeliveryContext').Coverage;
  sources?:BriefSource[];
  supplements?:BriefSource[];
  addedDesigns?:BriefSource[];
  briefId: string;
  version: number;
  title?: string;
  note?: string;
  proposed?: boolean;
  draftId?: string;
  decisions?: string[];
  openQuestions?: string[];
  messages?: BriefMessage[];
  original?: {
    note?: string;
    sources?: BriefSource[];
    components?: Array<{ id?: string; name?: string; ref?: string }>;
  };
  plan?: DraftDoc;
}

export interface DraftSummary {
  id: string;
  title?: string;
  version: number;
  briefId?: string;
  project?: string;
  platform?: string;
  baseSha?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface BehaviorItem {
  irName?: string;
  sr?: string;
  exceptionExemption?: string;
  id: string;
  requirement?: string;
  flow?: string;
  edgeCases?: string;
  architecture?: unknown;
  codeDesign?: unknown;
  flows?: unknown;
  cases?: string[];
  api?: { decision?: string; operations?: string[]; enums?: string[] };
  ui?: { kind?: string; route?: string };
}

export interface DraftTask {
  stage?: 'component'|'integration';
  componentsFrom?: string[];
  id: string;
  title?: string;
  kind?: string;
  paths?: string[];
  dependsOn?: string[];
  behaviors?: string[];
  agent?: string;
  execution?: { mode?: 'auto' | 'manual' | 'scheduled' | 'skip' | string; notBefore?: string };
}

export interface CaseStep {
  direction?: string;
  field?: string;
  target?: string;
  expected?: unknown;
  client?: string;
  action: string;
  testId?: string;
  path?: string;
  value?: unknown;
  method?: string;
  status?: number;
}

export interface DraftCase {
  sr?: string;
  title?: string;
  type?: string;
  stepsText?: string;
  id: string;
  owner?: string;
  check: string;
  expected?: string;
  priority?: string;
  category?: string;
  verifyMode?: string;
  precondition?: string;
  steps?: CaseStep[];
}

type DocumentDecision={generate:boolean;reason?:string;mode:'auto'|'required'};
export interface DraftDoc {
  documents?:{story?:DocumentDecision;cases?:DocumentDecision;policy:string};
  version?: string;
  project?: string;
  platform?: string;
  title?: string;
  baseSha?: string;
  origin?: { briefId?: string };
  behaviors?: BehaviorItem[];
  tasks?: DraftTask[];
  cases?: DraftCase[];
}

export interface ArtifactRef {
  sha256: string;
  type?: string;
}

export interface CheckCaseEvidence {
  capture?: { candidateSha?: string; initial?: number; reason?: string };
  frames?: ArtifactRef[];
  frame?: number;
  steps?:number;
  assertions?:number;
  trace?: ArtifactRef;
  id: string;
  status: string;
  summary?: string;
  screenshot?: ArtifactRef;
}

export interface VisualDiffPayload {
  images?: Partial<Record<'actual' | 'truth' | 'aligned' | 'diff' | 'original', ArtifactRef>>;
  truthSha?: string;
  actualSha?: string;
  diffSha?: string;
  diffPercent?: number;
  maxDiffPercent?: number;
  theme?: string;
  similarity?: number;
  truthDataUrl?: string;
  actualDataUrl?: string;
  diffDataUrl?: string;
}

export interface CheckEvidence {
  images?: VisualDiffPayload['images'];
  revision?: string;
  platform?: string;
  assessments?: Array<{id:string;status:string;reason?:string}>;
  context?:{mode?:string};
  findings?: Array<{path?:string;line?:number;summary?:string;severity?:string}>;
  agent?: string;
  candidateSha?: string;
  check: string;
  status: string;
  summary?: string;
  cases?: CheckCaseEvidence[];
  log?: ArtifactRef;
  report?: ArtifactRef;
  metrics?: Record<string, unknown>;
  visualDiff?: VisualDiffPayload;
}

export interface UnitAttempt {
  result?: Omit<UnitAttempt,'result'>;
  agent?: string;
  provider?: string;
  model?: string;
  status?: string;
  summary?: string;
  reason?: string;
  context?: {
    resumed?: boolean;
    requestedResume?: boolean;
    resumeRequested?:boolean;
    agent?:string;
    provider?:string;
    model?:string;
    handoff?: boolean;
    promptBytes?: number;
    tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?:number; total?: number };
    tools?: Array<{ name?: string; status?: string }>;
  };
}

export interface RunUnit {
  commit?:string;
  componentCheck?: {candidateSha:string;status:string;checks:CheckEvidence[];gaps:string[]};
  state: string;
  agent?: string;
  attempts?: UnitAttempt[];
}

export interface UsageRow {attempts?:number;cacheRead?:number;hasUsage?:boolean;total?:number;input?:number;output?:number;promptBytes?:number;unknownAttempts?:number}
export interface TokenSummary {
  total?: { unknownAttempts?:number; hasUsage?: boolean; total?: number; input?: number; output?: number; cacheRead?: number };
  byStage?: Record<string, UsageRow>;
  byAgent?:Record<string,{total:number;hasUsage:boolean}>;
  byModel?:Record<string,{total:number;hasUsage:boolean}>;
  byUnit?:Record<string,UsageRow>;
  hotspots?: Array<string|{message:string}>;
}

export interface CostSummary {
  input?: number;
  output?: number;
  cached?: number;
  total?: number;
  estimatedUsd?: number;
  model?: string | null;
}

export interface RunDigest {
  headline?: string;
  blockers?: string[];
  tasksDone?: number;
  tasksTotal?: number;
  checksPassed?: number;
  checksTotal?: number;
  costSummary?: CostSummary;
}

export interface RunSummary {
  canSupplement?: boolean;
  localCheckStatus?: string;
  modelModes?: Record<string,string>;
  modelRoles?: RoleModels;
  simulation?: boolean;
  tokens?: {input:number;output:number;cacheRead:number;total:number};
  id: string;
  title?: string;
  draftId?: string;
  draftVersion?: number;
  phase: string;
  paused?: boolean;
  reason?: string;
  message?:string;
  hold?: { code?: string; message?: string };
  profile?: string;
  platform?: string;
  round?: number;
  attempts?: number;
  sessionMode?: boolean;
  waitingForCandidate?: boolean;
  testOnly?: boolean;
  canRetest?: boolean;
  autoDraftPR?: boolean;
  closed?: boolean;
  manualAccepted?: boolean;
  deliveryStatus?: string;
  candidateSha?: string;
  requiredChecks?: string[];
  qualityChecks?: string[];
  waiting?: { manual?: string[]; scheduled?: string[] };
  decision?: { action?: string; manual?: boolean; acceptanceKey?: string };
  pr?: { number?: number; url?: string };
  mergePending?: boolean;
  active?: string[];
  buildDecisions?: {total:number;archived:number;returned:string[];replaced:number};
  dualPassed?: boolean;
  testingBase?: boolean;
  mergeResult?: {status?:string;code?:string};
  createdAt?: string;
  updatedAt?: string;
  tokenSummary?: TokenSummary;
  costSummary?: CostSummary;
  digest?: RunDigest;
}

export interface MergeCheck {
  status: 'PASS'|'FAIL'|'PENDING'|'NOT_RUN'|'NOT_APPLICABLE';
  reason?: string;
}
export interface MergeChecks {
  candidateSha?: string;
  baseSha: string;
  round: number;
  revision: string;
  eligible: boolean;
  tdd: MergeCheck & { redIds?: string[]; cases?: number };
  visual: MergeCheck & { comparisons?: Array<{ check:string; theme?:string; diffPercent:number; maxDiffPercent:number }> };
}
export interface RunDetail extends RunSummary {
  planHash?: string;
  mergeAuthorization?: {autoMerge:boolean;planHash:string;repository:string;target:string};
  mergeChecks?: MergeChecks;
  mergeBase?: string;
  repository?: string;
  target?: string;
  gitHandoff?: {baseSha?:string;candidateSha?:string;target?:string};
  caseExpectations?:Array<{id:string;expected?:string;check:string;owner?:string}>;
  planBehaviors?:BehaviorItem[];
  preflightEvidence?:CheckEvidence[];
  manual?:{localOnly?:boolean;checkStatus?:string;gaps?:string[];checkMessage?:string;key:string;verification?:string;checked:string[];note:string;steps:{id:string;requirement:string;flow:string;cases:string[]}[]};
  revision?: string;
  order?: string[];
  tasks?: DraftTask[];
  units?: Record<string, RunUnit>;
  stageAttempts?: Array<{stage?:string;result?:{checks?:CheckEvidence[]}}>;
  evidence?: CheckEvidence[];
  jobs?: Record<string, {
    state?: string; error?: string;
    stage?: string;
    unit?: string;
    status?: string;
    tools?: Array<{ name?: string; status?: string }>;
  }>;
  events?: Array<{ at: string; kind: string; data?: { unit?: string; stage?:string; status?: string; summary?: string; message?:string } }>;
  promptHistory?: Array<{
    role?:string;modelSource?:string;contextMode?:string;reviewMode?:string;promptBytes?:number;packetBytes?:number;inputBytes?:number;indexedRows?:number;proofCount?:number;
    stage?: string;
    unit?: string;
    agent?: string;
    provider?: string;
    model?: string;
    resumed?: boolean;
    tokens?: { input?: number; output?: number; total?: number; cacheRead?:number; cacheWrite?:number };
    tools?: Array<{ name?: string; status?: string }>;
  }>;
  acceptance?: {
    acceptanceKey: string;
    actions?: string[];
    prMode?:string;
    blocks?: Array<{id:string;summary:string;blockProof:ArtifactRef}>;
    round: number;
    previewAvailable?: boolean;
    repository?: string;
    target?: string;
    behaviors?: BehaviorItem[];
    cases?: Array<{ id: string; status: string; expected?: string }>;
  };
}

export interface TaskHistoryEntry {
  version: number;
  status: string;
  action?: string;
  message?: string;
  draftId?: string;
  at?: string;
}

export interface TaskRecord {
  taskId: string;
  title?: string;
  kind?: string;
  status: string;
  version: number;
  note?: string;
  expected?: string;
  briefId?: string;
  briefVersion?: number;
  draftId?: string;
  dependsOn?: string[];
  designs?: Array<{ id?: string; name?: string }>;
  history?: TaskHistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
}

export interface CaseVerdict {
  status?: 'PASS' | 'FAIL' | 'BLOCK' | '';
  remark?: string;
  updatedAt?: string;
}

export interface WorkflowSnapshot {
  direct: boolean;
  info: ProjectInfo | null;
  briefs: BriefSummary[];
  drafts: DraftSummary[];
  runs: RunSummary[];
}

export interface WorkflowClient {
  projectInfo: (projectId: string, force?: boolean) => Promise<ProjectInfo | null>;
  invoke: (projectId: string, action: string, input?: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
  clearCache: (projectId?: string) => void;
  snapshot: (projectId: string, opts?: { includeBriefs?: boolean }) => Promise<WorkflowSnapshot>;
}

export interface WorkbenchStoreState {
  project: Project | null;
  projectInfo: ProjectInfo | null;
  view: string;
  epoch: number;
  planSelection: { kind: 'brief' | 'draft' | 'run' | 'tickets'; id: string; version?: number } | null;
  archiveFilter: { kind: string; status: string; query: string; selected: { type: string; id: string } | null };
}

export interface WorkbenchStore {
  state: WorkbenchStoreState;
  nextEpoch: () => number;
  setProject: (project: Project | null) => void;
}

export interface WorkbenchViewDeps {
  projects?: () => Project[];
  $: (id: string) => HTMLElement | null;
  element: (tag: string, text?: string, className?: string) => HTMLElement;
  call: (name: string, args?: Record<string, unknown>) => Promise<any>;
  wf: WorkflowClient;
  go: (screen: string, projectId?: string, push?: boolean) => void;
  store: WorkbenchStore;
  tasks: (projectId: string, taskId?: string) => void;
  refresh: () => void;
  openModels?: () => void;
  openBindings?: () => void;
}

export function platformBadge(platform?: string): { label: string; tone: BadgeTone } {
  const p = String(platform || '').toLowerCase();
  if (p === 'arkui' || p === 'harmonyos' || p === 'ohos') return { label: '鸿蒙 ArkUI', tone: 'teal' };
  if (p === 'android') return { label: 'Android', tone: 'green' };
  if (p === 'ios') return { label: 'iOS', tone: 'sky' };
  if (p === 'generic' || p === 'backend') return { label: '通用服务', tone: 'neutral' };
  return { label: 'Web 前端', tone: 'blue' };
}

export interface TaskHistory {
  project:string;
  draftId:string;
  taskId:string;
  current:number|null;
  rounds:Array<{
    runId:string; draftVersion?:number; round:number; updatedAt?:string;
    attemptIds:string[]; candidate?:string; pr?:number; build:string|null; commit?:string;
    verifiedSource:boolean; checks:Array<{check:string;status:string}>;
  }>;
}
