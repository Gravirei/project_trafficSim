/**
 * Shared types mirroring the backend REST contracts (Phase 4).
 * Keep this in sync with backend/src/routes/{junctions,commands,telemetry}.routes.ts
 * and backend/src/models/{junction,phaseDuration,eventLog}.model.ts.
 */

export type Interval = 'G' | 'Y' | 'R' | 'WALK';
export type Mode = 'fixed' | 'actuated' | 'manual';
export type LogTag = 'phase' | 'ev' | 'ped' | 'mode' | 'sys';

export interface ApiPhase {
  name: string;
  short: string;
  dur: 'thru' | 'left';
  moves: [number, 'L' | 'T' | 'R' | '*'][];
}

export interface ApiJunction {
  id: string;
  code: string;
  name: string;
  /** The zone it belongs to, on the list endpoint. */
  zone?: string | null;
  shape: 'cross' | 'round' | 'y' | 't' | 'penta';
  legs: number;
  leg_angles: number[];
  leg_names: string[];
  leg_full: string[];
  map_pos: { lat: number; lng: number };
  geometry: Record<string, number | boolean>;
  phases: ApiPhase[];
  move_w: Record<'L' | 'T' | 'R' | '*', number>;
  created_at: string;
}

/**
 * A street between two junctions, or a stub that leaves one junction and
 * reaches no other. `bId` is null for a stub.
 */
export interface ApiJunctionLink {
  id: number;
  a_id: string;
  a_leg: number;
  b_id: string | null;
  b_leg: number | null;
  road: string | null;
  length_m: number | null;
  coords: [number, number][];
}

export interface ApiSnapshot {
  junctionId: string;
  simT: number;
  phase: number;
  interval: Interval;
  resting: boolean;
  pedPending: boolean;
  pedActive: boolean;
  preempt: { k: number; evId: string } | null;
  queues: number[];
  served: number;
  waitAvg: number;
  waitMax: number;
}

export interface ApiEvent {
  id: number;
  junction_id: string;
  t: number;
  tag: LogTag;
  msg: string;
  recorded_at: string;
}

export type ApiRole = 'ADMIN' | 'MAINTAINER';

export interface ApiUser {
  id: number;
  username: string;
  email: string;
  role: ApiRole;
  mustChangePassword: boolean;
}

/** The permissions a maintainer can hold. An administrator needs none of them. */
export type ApiPermission = 'control' | 'mode' | 'manual' | 'preempt' | 'timing';

export interface ApiLoginResponse {
  token: string;
  user: ApiUser;
  subsystemIds: number[];
  /** null means every junction, which is the administrator case. */
  controllableJunctionIds: string[] | null;
  permissions: ApiPermission[];
}

/** Everything the console needs to render the right shell for this account. */
export interface ApiSession {
  user: Omit<ApiUser, 'email'>;
  subsystemIds: number[];
  /** null means every junction, which is the administrator case. */
  controllableJunctionIds: string[] | null;
  /** What this account may do to a junction; an administrator holds none of them and passes anyway. */
  permissions: ApiPermission[];
}

export interface ApiAdminUser {
  id: number;
  username: string;
  email: string | null;
  role: ApiRole;
  must_change_password: boolean;
  created_at: string;
  subsystemIds: number[];
}

export interface ApiSubsystem {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  created_at: string;
  junction_ids: string[];
  maintainer_count: number;
}

export interface ApiAuditEntry {
  id: string;
  actor_id: number | null;
  actor_username: string | null;
  actor_role: string | null;
  junction_id: string | null;
  action: string;
  before: unknown;
  after: unknown;
  created_at: string;
}

export interface ApiCommandResult {
  ok: boolean;
  reason?: string;
  status?: Record<string, unknown>;
}

export interface ApiSparkPoint {
  t: number;
  v: number;
}

// ── Analytics + history (authenticated read-only) ─────────────────────────
export type AnalyticsWindow = '15m' | '1h' | '6h' | '24h' | '7d';
export type AnalyticsBucket = '1' | '5' | '15' | '60';
export type ControlMode = 'fixed' | 'actuated' | 'ai' | 'manual';

export interface ApiAnalyticsFilter {
  window?: AnalyticsWindow;
  junctionId?: string;
  modes?: ControlMode[];
}

export interface ApiAnalyticsKpis {
  avgWait: number;
  avgQueue: number;
  p95Queue: number;
  peakQueue: number;
  served: number;
  /** Vehicles per hour across the whole window. */
  throughput: number;
  samples: number;
  windowedSamples: number;
  legacySamples: number;
  /** False when the average wait fell back to the stored running average. */
  windowed: boolean;
  modes: Array<{ mode: string; samples: number }>;
}

export interface ApiTrendPoint {
  t: string;
  avgWait: number;
  avgQueue: number;
  peakQueue: number;
  /** Vehicles per hour in this bucket. */
  throughput: number;
  samples: number;
}

export interface ApiRelease {
  at: string;
  label: string;
}

export interface ApiAnalyticsTrend {
  points: ApiTrendPoint[];
  annotations: { releases: ApiRelease[]; restarts: string[] };
}

export interface ApiAnalyticsTrendResponse {
  data: ApiAnalyticsTrend;
  meta: { window: AnalyticsWindow; bucketMinutes: number; junctionId: string | null };
}

export interface ApiHeatCell {
  junctionId: string;
  code: string;
  name: string;
  hour: string;
  avgQueue: number;
}

export interface ApiAnalyticsHeatmap {
  hours: string[];
  cells: ApiHeatCell[];
}

export interface ApiModeWait {
  mode: string;
  samples: number;
  windowedSamples: number;
  legacySamples: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface ApiAnalyticsDistributions {
  modeWait: ApiModeWait[];
  queueHistogram: Array<{ bin: number; count: number }>;
}

export interface ApiJunctionStat {
  junctionId: string;
  code: string;
  name: string;
  avgWait: number;
  avgQueue: number;
  p95Queue: number;
  peakQueue: number;
  samples: number;
}

export interface ApiAlertsByHour {
  hours: string[];
  rules: Array<{ rule: string; counts: number[] }>;
  total: number;
}

export interface ApiAnalyticsSummary {
  window: AnalyticsWindow;
  junctionId: string | null;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  avgQueue: number;
  samples: number;
  served: number;
  pedCalls: number;
  preempts: number;
  byJunction: Array<{
    junctionId: string;
    samples: number;
    avgWait: number;
    p95Queue: number;
    peakQueue: number;
  }>;
}

export interface ApiAnalyticsPoint {
  t: string;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  samples: number;
}

export interface ApiHistoryRow {
  id: number;
  junction_id: string;
  mode: string;
  recorded_at: string;
  sim_t: number;
  phase: number;
  interval: string;
  queues: number[];
  queue_max: number;
  queue_avg: number;
  /** Cumulative since the simulator started. */
  wait_avg: number;
  wait_max: number;
  served: number;
  /** Vehicles served since the previous snapshot; null before V017. */
  served_delta: number | null;
  /** Mean wait of those vehicles; null before V017 or when none were served. */
  wait_interval: number | null;
  ped_active: boolean;
  preempt_active: boolean;
  /**
   * How many snapshots a downsampled row's bucket holds. Only a window longer
   * than the raw maximum comes back bucketed, and only then does a row carry
   * this; its queues are then the average per approach over the bucket.
   */
  samples?: number | null;
}

export interface ApiOverviewPoint {
  t: string;
  avgQueue: number;
  avgWait: number;
  samples: number;
}

export type ApiEventSeverity = 'critical' | 'warning' | 'info';

export interface ApiHistoryEvent {
  kind: 'alert' | 'event';
  id: string;
  at: string;
  severity: ApiEventSeverity;
  title: string;
  detail: string | null;
  rule: string | null;
  state: string | null;
  resolvedAt: string | null;
  tag: string | null;
}

export interface ApiHistoryResponse {
  data: ApiHistoryRow[];
  meta: {
    limit: number;
    page: number;
    count: number;
    hasMore: boolean;
    junctionId: string | null;
    from: string;
    to: string;
    /** True when a long window came back as buckets rather than snapshots. */
    bucketed?: boolean;
    /** The width of one bucket in seconds; absent or null on a raw window. */
    bucketSeconds?: number | null;
  };
}

export interface ApiHistoryQuery {
  junctionId?: string;
  limit?: number;
  page?: number;
  from?: string;
  to?: string;
}

export type ApiAutonomy = 'off' | 'suggest' | 'auto';
export type ApiAiPolicy = 'off' | 'suggest' | 'auto';
export type ApiAiAction = 'timing' | 'prefer' | 'wo' | 'mode' | 'wave' | 'rule';
export type ApiAiCapability =
  'orb' | 'review' | 'incidents' | 'brief' | 'test' | 'wave' | 'chatActions';
export type ApiAiProvider = 'openai' | 'openrouter' | 'ollama' | 'custom';

export interface ApiAiLimits {
  minFloor: number;
  maxCeil: number;
  stepPct: number;
  cooldownMin: number;
  aiModeMax: number;
}

export interface ApiAiModelPrice {
  inputPerM: number;
  cachedInputPerM?: number;
  outputPerM: number;
  offPeak?: {
    factor: number;
    /** Peak windows in UTC, as [from, to) pairs. */
    windowsUtc: Array<[string, string]>;
    weekdaysOnly: boolean;
  };
}

/** What an operator entered for a model the provider does not describe. */
export interface ApiAiModelMeta {
  contextLength?: number;
  maxOutput?: number;
  price?: ApiAiModelPrice;
  source?: string;
}

export interface ApiAiConfig {
  autonomy: ApiAutonomy;
  actionPolicy: Record<ApiAiAction, ApiAiPolicy>;
  capabilities: Record<ApiAiCapability, boolean>;
  limits: ApiAiLimits;
  junctionScope: string[];
  privacy: { hist: boolean; alerts: boolean; names: boolean };
  warnPct: number;
  maxTokens: number;
  fallbackModel: string | null;
  provider: ApiAiProvider;
  baseUrl: string;
  model: string;
  reviewIntervalS: number;
  dailyCapUsd: number;
  /** Whether the last connection test found the model able to call tools. */
  toolsSupported?: boolean;
  modelMeta: Record<string, ApiAiModelMeta>;
  updatedAt: string;
}

export interface ApiAiConfigResponse {
  config: ApiAiConfig;
  hasKey: boolean;
  keyHint: string | null;
  secretConfigured: boolean;
  spend: { spent_usd: string; reviews: number };
  /** Today's spend split by where each decision's cost came from. */
  spendBySource: Record<string, number>;
}

export interface ApiAiConfigPatch {
  modelMeta?: Record<string, ApiAiModelMeta>;
  autonomy?: ApiAutonomy;
  actionPolicy?: Record<ApiAiAction, ApiAiPolicy>;
  capabilities?: Record<ApiAiCapability, boolean>;
  limits?: ApiAiLimits;
  junctionScope?: string[];
  privacy?: { hist: boolean; alerts: boolean; names: boolean };
  warnPct?: number;
  maxTokens?: number;
  fallbackModel?: string | null;
  provider?: ApiAiProvider;
  baseUrl?: string;
  model?: string;
  apiKey?: string | null;
  reviewIntervalS?: number;
  dailyCapUsd?: number;
}

export interface ApiAiPerformance {
  hours: string[];
  ai: Array<number | null>;
  adaptive: Array<number | null>;
  aiJunctions: string[];
  adaptiveJunctions: string[];
}

export interface ApiAiConfigChange {
  id: string;
  at: string;
  actor: string | null;
  role: string | null;
  action: string;
  before: unknown;
  after: unknown;
}

export interface ApiAiDecision {
  id: string;
  junction_id: string;
  decided_at: string;
  input_state: unknown;
  proposed: unknown;
  applied: unknown;
  accepted: boolean;
  reject_reason: string | null;
  reasoning: string | null;
  prompt_tokens: number | null;
  output_tokens: number | null;
  cost_usd: string;
  latency_ms: number | null;
}

export interface ApiDevice {
  junction_id: string;
  cabinet_id: string;
  firmware: string;
  comms_state: 'online' | 'degraded' | 'offline';
  power_state: 'mains' | 'battery';
  last_heartbeat: string;
  detector_faults: number;
  detector_total: number;
}

export type ApiAlertSeverity = 'info' | 'warning' | 'critical';
export type ApiAlertState = 'open' | 'acknowledged' | 'resolved';

export interface ApiAlert {
  id: string;
  junction_id: string;
  rule: string;
  severity: ApiAlertSeverity;
  title: string;
  detail: string | null;
  title_key?: string | null;
  detail_key?: string | null;
  params?: Record<string, string | number> | null;
  state: ApiAlertState;
  opened_at: string;
  acknowledged_by: number | null;
  acknowledged_at: string | null;
  ack_note: string | null;
  resolved_at: string | null;
}

export interface ApiModePerformance {
  mode: string;
  samples: number;
  avg_wait: number;
  p95_queue: number;
  peak_queue: number;
  served: number;
  firstSeen: string;
  lastSeen: string;
}

export interface ApiDemandRow {
  junction_id: string;
  served: number;
  avg_queue: number;
  samples: number;
}

export type ApiExperimentMode = 'fixed' | 'actuated' | 'ai' | 'manual';

export interface ApiSeriesPoint {
  t: number;
  queue: number;
  served: number;
}

export interface ApiExperimentRun {
  id: string;
  mode: ApiExperimentMode;
  served: number;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  throughput: number;
  maxWait: number;
  /** Queue and served every 15 simulated seconds; null for runs before V018. */
  series: ApiSeriesPoint[] | null;
}

export interface ApiExperiment {
  id: string;
  junction_id: string;
  code: string;
  junction_name: string;
  leg_names: string[];
  phase_count: number;
  name: string;
  seed: string;
  duration_s: number;
  demand_profile: number[];
  modes: ApiExperimentMode[];
  status: 'pending' | 'running' | 'complete' | 'failed';
  error: string | null;
  created_at: string;
  completed_at: string | null;
  created_by: string | null;
  runs: ApiExperimentRun[];
}

export interface ApiExperimentSummaryRun {
  mode: ApiExperimentMode;
  avgWait: number;
  p95Queue: number;
  throughput: number;
  served: number;
}

export interface ApiExperimentSummary {
  id: string;
  junction_id: string;
  code: string;
  name: string;
  status: string;
  modes: ApiExperimentMode[];
  seed: string;
  duration_s: number;
  created_at: string;
  completed_at: string | null;
  runs: ApiExperimentSummaryRun[];
}

export interface ApiInboxCounts {
  /** Suggestions waiting for this account to decide. */
  needsYou: number;
  total: Record<ApiInboxFolder, number>;
  unread: Record<ApiInboxFolder, number>;
  /** The newest waiting suggestion, so a nudge can link straight to it. */
  next: { id: string; title: string } | null;
}

export interface ApiAiConversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ApiAiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
  proposals: string[];
  created_at: string;
}

/* ---------------------------------------------------------- assistant cards */

/**
 * Text the API sends as a message key with its parameters, alongside the
 * English sentence it wrote — kept for the audit log, the CSV and old rows.
 */
export interface ApiServerText {
  key: string;
  params?: Record<string, string | number>;
  text?: string | null;
}

/** What the console renders: a key from the API, or a plain string. */
export type ApiText = ApiServerText | string;

export interface ApiActionCheck {
  level: 'ok' | 'warn' | 'bad';
  text: ApiText;
}

export interface ApiActionRow {
  label: ApiText;
  before: ApiText;
  after: ApiText;
}

export interface ApiActionField {
  name: string;
  label: ApiText;
  placeholder: ApiText;
  /** What the server suggests, already in the box for the person to change. */
  value?: string;
  type: 'text' | 'email';
}

export interface ApiActionFix {
  id: string;
  label: ApiText;
}

/** What the server built for a card. The client renders this, never model text. */
export interface ApiActionPreview {
  title: ApiText;
  verb: ApiText;
  lead?: ApiText;
  rows: ApiActionRow[];
  checks: ApiActionCheck[];
  typed?: string;
  fields?: ApiActionField[];
  fixes?: ApiActionFix[];
  junction?: string | null;
  undoable: boolean;
  doneNote?: ApiText;
  fingerprint?: string;
}

export type ApiActionStatus =
  'pending' | 'executed' | 'cancelled' | 'expired' | 'failed' | 'undone';

export interface ApiAssistantAction {
  id: string;
  conversationId: string | null;
  userId: number;
  kind: string;
  level: number;
  params: Record<string, unknown>;
  preview: ApiActionPreview;
  status: ApiActionStatus;
  createdAt: string;
  expiresAt: string;
  decidedBy: number | null;
  decidedAt: string | null;
  result: Record<string, unknown> | null;
  undo: Record<string, unknown> | null;
  undoneAt: string | null;
}

export interface ApiActionApproval {
  action: ApiAssistantAction;
  result: Record<string, unknown> | null;
  /** Shown once, on this screen only. */
  secret?: { kind: 'inviteUrl' | 'temporaryPassword'; value: string };
  alreadyDecided: boolean;
}

export interface ApiSummaryKpi {
  value: string;
  label: string;
  delta: string | null;
  tone: 'good' | 'bad' | '';
}

export interface ApiSummary {
  preset: string;
  range: { from: string; to: string; label: string };
  coverage: { firstDataAt: string | null; note: string | null };
  kpis: ApiSummaryKpi[];
  series: Array<{ at: string; label: string; wait: number | null }>;
  seriesKind: 'hourly' | 'daily';
  facts: {
    worstJunction: { code: string; name: string; avgWaitS: number } | null;
    bestJunction: { code: string; name: string; avgWaitS: number } | null;
    openAlerts: number;
    mutedAlerts: number;
    incidents: number;
    restarts: number;
    release: { at: string; label: string } | null;
    modeChangesStillActive: Array<{ code: string; mode: string }>;
    scheduleGaps: Array<{ day: string; shift: string }>;
    aiDecisions: number;
    aiActions: number;
    alertsByRule: Record<string, number>;
  };
}

export interface ApiSummaryQuery {
  preset: 'today' | '7d' | 'month' | 'day' | 'range';
  date?: string;
  from?: string;
  to?: string;
}

export interface ApiChatRequest {
  conversationId?: string;
  message: string;
  context: { route: string; junctionCode?: string; locale: ApiLocale; theme: ApiThemeMode };
}

/** One thing the assistant can never do. A turn's refusals travel together. */
export interface ApiRefusalItem {
  topic: string;
  title: ApiText;
  explanation: ApiText;
  tabs: Array<{ label: string; tab: string }>;
}

/** The languages the console is written in. */
export type ApiLocale = 'en' | 'ja' | 'zh' | 'ko';
/** What an operator chose; `system` follows the operating system. */
export type ApiThemeMode = 'dark' | 'light' | 'system';

/** What the account saved. Null means it never chose, so the browser's own
 *  setting stands. */
export interface ApiPreferences {
  locale: ApiLocale | null;
  theme: ApiThemeMode | null;
}

/** The card that offers the two settings as buttons. */
export interface ApiPreferencesCard {
  languages: Array<{ code: ApiLocale; nativeName: string }>;
  themes: ApiThemeMode[];
  current: { locale: ApiLocale; theme: ApiThemeMode };
}

/** One event of a streamed answer. */
export type ApiChatEvent =
  | { type: 'meta'; conversationId: string }
  | { type: 'action'; actionId: string }
  | { type: 'card'; cardType: 'summary'; payload: ApiSummary }
  | { type: 'card'; cardType: 'preferences'; payload: ApiPreferencesCard }
  | { type: 'preferences'; locale?: ApiLocale; theme?: ApiThemeMode }
  | { type: 'open-settings' }
  | { type: 'navigate'; href: string; title: ApiText; path: string; note?: ApiText }
  | { type: 'refusal'; items: ApiRefusalItem[] }
  | { type: 'tool'; phase: 'start'; name: string; args: string }
  | { type: 'tool'; phase: 'end'; name: string; ok: boolean }
  | { type: 'text'; delta: string }
  | { type: 'proposal'; suggestionId: string; title: string }
  | { type: 'error'; message: string; kind?: string | null }
  | { type: 'done'; conversationId: string; messageId: string; stop: string };

export interface ApiAiStatus {
  /** A model is configured and reachable in principle. */
  configured: boolean;
  /** The bot is switched on in AI control. */
  orb: boolean;
  autonomy: ApiAutonomy;
  /** The saved model is the fake one that ships with the backend. */
  testModel: boolean;
}

export type ApiInboxFolder =
  'need' | 'all' | 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing' | 'done';

export type ApiInboxKind = 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing' | 'notice';

export interface ApiInboxItem {
  /** `kind:numericId`, which is also what the URL carries. */
  id: string;
  kind: ApiInboxKind;
  title: string;
  titleI18n?: ApiServerText | null;
  preview: string;
  junctions: string[];
  time: string;
  unread: boolean;
  state: string | null;
  /** Waiting for this account to decide: it is open and this account may act. */
  need: boolean;
  muted: boolean;
}

export interface ApiInboxList {
  items: ApiInboxItem[];
  nextCursor: number | null;
  muted: { count: number; incidentId: string | null; incidentTitle: string | null } | null;
}

export interface ApiInboxItemDetail {
  id: string;
  kind: ApiInboxKind;
  /** Whether this account may decide the item, and who does when it may not. */
  act?: { allowed: boolean; reason?: string };
  title: string;
  titleI18n?: ApiServerText | null;
  junctions: string[];
  time: string;
  state: string | null;
  need: boolean;
  unread: boolean;
  data: Record<string, unknown>;
}

export interface ApiAiModel {
  id: string;
  name: string;
  contextLength: number | null;
  /** USD per million tokens; null when the provider does not say. */
  priceInPerM: number | null;
  priceOutPerM: number | null;
  priceVaries: boolean;
  tools: boolean;
  structuredOutput: boolean;
  free: boolean;
  local: boolean;
}

export interface ApiAiCatalogue {
  provider: string;
  baseUrl: string;
  models: ApiAiModel[];
  fetchedAt: string;
  /** Set when this is the last good list and the newest fetch failed. */
  error: string | null;
  stale: boolean;
}

export interface ApiAiTestDraft {
  provider: ApiAiProvider;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

/** What a connection test found, one line per check. */
export interface ApiAiTestResult {
  connected: boolean;
  latencyMs: number;
  model: string;
  json: boolean;
  tools: boolean;
  toolsReason: string | null;
  error: string | null;
  kind: string | null;
}

/** Who an invite is for, as the public page shows it. */
export interface ApiInvite {
  fullName: string;
  username: string;
  email: string | null;
  expiresAt: string;
}

/* ------------------------------------------------------------ maintainers */

export type ApiMaintainerStatus = 'on' | 'off' | 'leave' | 'invited' | 'suspended';

export interface ApiMaintainerZone {
  zoneId: number;
  slug: string;
  name: string;
  color: string | null;
  role: 'primary' | 'backup';
  junctions: string[];
}

export interface ApiMaintainer {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  title: string | null;
  status: ApiMaintainerStatus;
  createdAt: string;
  zones: ApiMaintainerZone[];
  junctionCount: number;
  permissions: string[];
  openItems: number;
  medianAckSeconds: number | null;
  acks7d: number;
  commands7d: number;
  lastActivity: { text: string; at: string } | null;
  invite: { expiresAt: string; sentAt: string } | null;
  leave: { fromDay: string; toDay: string; note: string | null } | null;
}

export interface ApiMaintainerDetail extends ApiMaintainer {
  lastLoginAt: string | null;
  tokenVersion: number;
  mustChangePassword: boolean;
  suspendedAt: string | null;
  acksPerDay: Array<{ day: string; acks: number }>;
  leaves: Array<{ id: string; fromDay: string; toDay: string; note: string | null }>;
  shifts: Array<{ day: string; kind: 'M' | 'E' | 'N' }>;
  todayActivity: Array<{ action: string; text: string; at: string }>;
}

export interface ApiCoveragePerson {
  id: number;
  name: string;
  username: string;
  status: ApiMaintainerStatus;
}

export interface ApiZoneCoverage {
  zoneId: number;
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  junctions: string[];
  primaries: ApiCoveragePerson[];
  backups: ApiCoveragePerson[];
  onShiftNow: ApiCoveragePerson[];
  warnings: Array<{ level: 'bad' | 'warn'; text: ApiText }>;
}

export interface ApiShiftRow {
  userId: number;
  day: string;
  kind: 'M' | 'E' | 'N';
}

export interface ApiSchedule {
  week: string;
  days: string[];
  shifts: ApiShiftRow[];
  leave: Array<{ id: string; userId: number; fromDay: string; toDay: string; note: string | null }>;
  onDuty: Array<{ day: string; M: number; E: number; N: number }>;
  people: Array<{ id: number; fullName: string; username: string; status: ApiMaintainerStatus }>;
}

export interface ApiShiftViolation {
  userId: number;
  day: string;
  message: ApiText;
}

export type ApiActivityKind = 'control' | 'mode' | 'preempt' | 'ack' | 'login' | 'admin';

export interface ApiActivityEntry {
  id: string;
  kind: ApiActivityKind;
  at: string;
  userId: number | null;
  username: string | null;
  text: string;
  junction: string | null;
  flagged: boolean;
  suggestionId: string | null;
}

export interface ApiInviteResult {
  maintainer: ApiMaintainerDetail;
  inviteUrl: string | null;
  temporaryPassword: string | null;
}

/** One phase of a timing plan, as the console shows it. */
export interface ApiTimingPhase {
  idx: number;
  /** The stored English name, for the audit log; a reader never sees it. */
  name: string;
  kind: 'thru' | 'left';
  legs: number[];
  /** Which approach each movement uses, so the console can name the phase. */
  moves: Array<[number, string]>;
  green: number;
  minGreen: number;
  maxGreen: number;
  aiMinGreen: number | null;
  aiMaxGreen: number | null;
  aiSetAt: string | null;
  /** The box the AI may tune inside: the limits, narrowed to the AI bounds. */
  effective: { min: number; max: number } | null;
}

/** The values of a plan, without the phases' names or the limits. */
export interface ApiTimingValues {
  yellow: number;
  allred: number;
  phases: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }>;
}

export interface ApiTimingLimits {
  thru: { min: number; max: number };
  left: { min: number; max: number };
  yellow: { min: number; max: number };
  allred: { min: number; max: number };
  range: { min: number; max: number };
}

/** The open notice that a maintainer changed this plan, for an administrator. */
export interface ApiTimingNotice {
  id: string;
  actor: string | null;
  at: string;
  reason: string | null;
  via: string | null;
  previous: ApiTimingValues;
}

/** The sandbox comparison a suggestion carries, when one ran. */
export interface ApiTimingSandboxTest {
  experimentId: number;
  now: { avgWait: number; p95Queue: number; served: number };
  proposed: { avgWait: number; p95Queue: number; served: number };
  changePct: number;
}

/** The AI's open request to widen a limit at this junction. */
export interface ApiTimingWidenRequest {
  id: string;
  idx: number;
  to: number;
  why: string[];
  whyI18n: ApiServerText[];
  test: ApiTimingSandboxTest | null;
  testReason: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface ApiTimingPlan {
  yellow: number;
  allred: number;
  /** The leg codes, so a phase can be named by the approaches it serves. */
  legNames: string[];
  phases: ApiTimingPhase[];
  limits: ApiTimingLimits;
  /** The AI's own bounds, from AI control. */
  aiBounds: { min: number; max: number };
  updatedAt: string | null;
  updatedBy: string | null;
  canEdit: boolean;
  notice: ApiTimingNotice | null;
  widenRequest: ApiTimingWidenRequest | null;
}

export interface ApiTimingPatch {
  yellow?: number;
  allred?: number;
  phases?: Array<{ idx: number; green?: number; minGreen?: number; maxGreen?: number }>;
  reason?: string;
  alsoSetFixed?: boolean;
}

export interface ApiTimingMove {
  leg: number;
  flow: number;
  lanes: number;
}

export interface ApiTimingSuggestion {
  greens: number[];
  cycle: number;
  source: 'controller' | 'history';
  days: number;
  phases: Array<{
    idx: number;
    name: string;
    kind: 'thru' | 'left';
    flow: number;
    lanes: number;
    moves: ApiTimingMove[];
  }>;
  legs: number[];
}

export interface ApiTimingTest {
  experimentId: number;
  currentWait: number;
  draftWait: number;
}

export interface ApiTimingHistoryRow {
  id: string;
  at: string;
  actor: string | null;
  kind: 'plan' | 'mode';
  reason: string | null;
  via: string | null;
  plan: { before: ApiTimingValues | null; after: ApiTimingValues | null } | null;
  mode: { before: string | null; after: string | null } | null;
}

/** One phase on a Timing plans card: what it serves, its green and its load. */
export interface ApiTimingOverviewPhase {
  idx: number;
  /** The stored English name, for the audit log; a reader never sees it. */
  name: string;
  kind: 'thru' | 'left';
  legs: number[];
  /** Which approach each movement uses, so the console can name the phase. */
  moves: Array<[number, string]>;
  green: number;
  load: number;
}

/** One junction on the Timing plans list, with the load its plan carries. */
export interface ApiTimingOverviewRow {
  id: string;
  code: string;
  name: string;
  zone: string;
  mode: string;
  lanes: number;
  legs: Array<{ name: string; angle: number }>;
  phases: ApiTimingOverviewPhase[];
  yellow: number;
  allred: number;
  cycle: number;
  busiest: { idx: number; load: number };
  /** Seconds, or null past three minutes, where the estimate says nothing. */
  estWait: number | null;
  updatedAt: string | null;
  flags: {
    nearCapacity: boolean;
    aiRequest: boolean;
    changedAt: string | null;
    changedBy: { name: string } | null;
  };
  canEdit: boolean;
}
