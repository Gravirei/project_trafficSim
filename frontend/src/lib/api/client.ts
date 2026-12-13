/**
 * Typed REST client for the GREENWAVE backend.
 * Reads the JWT from a closure so callers don't have to thread it
 * through every call site. The base URL comes from NEXT_PUBLIC_API_URL.
 */
import type {
  ApiAdminUser,
  ApiAlertsByHour,
  ApiAnalyticsDistributions,
  ApiAnalyticsFilter,
  ApiAnalyticsHeatmap,
  ApiAnalyticsKpis,
  ApiAnalyticsTrendResponse,
  ApiDemandRow,
  ApiJunctionStat,
  ApiExperiment,
  ApiExperimentMode,
  ApiExperimentSummary,
  ApiModePerformance,
  ApiAlert,
  ApiDevice,
  ApiAiConfigChange,
  ApiAiConfigPatch,
  ApiAiConfigResponse,
  ApiAiDecision,
  ApiAiPerformance,
  ApiAiTestResult,
  ApiAiTestDraft,
  ApiAiCatalogue,
  ApiAiConversation,
  ApiAiMessage,
  ApiChatEvent,
  ApiChatRequest,
  ApiAssistantAction,
  ApiActionApproval,
  ApiSummary,
  ApiSummaryQuery,
  ApiLocale,
  ApiThemeMode,
  ApiPreferences,
  ApiInvite,
  ApiMaintainer,
  ApiMaintainerDetail,
  ApiZoneCoverage,
  ApiSchedule,
  ApiActivityEntry,
  ApiInviteResult,
  ApiInboxCounts,
  ApiInboxFolder,
  ApiInboxItemDetail,
  ApiInboxKind,
  ApiInboxList,
  ApiAiStatus,
  ApiAuditEntry,
  ApiSession,
  ApiSubsystem,
  AnalyticsBucket,
  AnalyticsWindow,
  ApiAnalyticsPoint,
  ApiAnalyticsSummary,
  ApiCommandResult,
  ApiEvent,
  ApiHistoryEvent,
  ApiHistoryQuery,
  ApiHistoryResponse,
  ApiOverviewPoint,
  ApiJunction,
  ApiJunctionLink,
  ApiLoginResponse,
  ApiSnapshot,
  ApiSparkPoint,
  ApiTimingHistoryRow,
  ApiTimingOverviewRow,
  ApiTimingPatch,
  ApiTimingPlan,
  ApiTimingSuggestion,
  ApiTimingTest,
} from './types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken: () => string | null;
  fetchImpl?: typeof fetch;
}

export interface ApiClient {
  login(email: string, password: string): Promise<ApiLoginResponse>;
  me(): Promise<ApiSession>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  listUsers(): Promise<ApiAdminUser[]>;
  createUser(input: {
    username: string;
    email: string;
    password: string;
    subsystemIds: number[];
  }): Promise<ApiAdminUser>;
  setUserSubsystems(userId: number, subsystemIds: number[]): Promise<void>;
  resetUserPassword(userId: number, password: string): Promise<void>;
  deleteUser(userId: number): Promise<void>;
  listSubsystems(): Promise<ApiSubsystem[]>;
  createSubsystem(input: {
    slug: string;
    name: string;
    description: string | null;
  }): Promise<ApiSubsystem>;
  updateSubsystem(
    id: number,
    input: { name: string; description: string | null }
  ): Promise<ApiSubsystem>;
  assignJunctionSubsystem(junctionId: string, subsystemId: number): Promise<void>;
  getAudit(limit?: number, offset?: number): Promise<ApiAuditEntry[]>;
  getFleet(): Promise<ApiDevice[]>;
  getModePerformance(window?: AnalyticsWindow, junctionId?: string): Promise<ApiModePerformance[]>;
  getDemandThroughput(window?: AnalyticsWindow): Promise<ApiDemandRow[]>;
  listExperiments(): Promise<ApiExperimentSummary[]>;
  getExperiment(id: string): Promise<ApiExperiment>;
  rerunExperiment(id: string): Promise<ApiExperiment>;
  createExperiment(input: {
    junctionId: string;
    name: string;
    modes: ApiExperimentMode[];
    durationS: number;
    demand: number[];
    seed?: number;
  }): Promise<ApiExperiment>;
  getAlerts(state?: 'open' | 'acknowledged' | 'resolved'): Promise<ApiAlert[]>;
  acknowledgeAlert(id: string, note: string | null): Promise<void>;
  getAiConfig(): Promise<ApiAiConfigResponse>;
  updateAiConfig(patch: ApiAiConfigPatch): Promise<ApiAiConfigResponse>;
  testAiConnection(draft?: ApiAiTestDraft): Promise<ApiAiTestResult>;
  getAiModels(opts?: {
    provider?: string;
    baseUrl?: string;
    refresh?: boolean;
  }): Promise<ApiAiCatalogue>;
  stopAi(): Promise<{ reverted: number; junctions: string[]; config: ApiAiConfigResponse }>;
  getAiPerformance(window?: AnalyticsWindow): Promise<ApiAiPerformance>;
  getAiConfigHistory(limit?: number): Promise<ApiAiConfigChange[]>;
  getAiDecisions(junctionId: string, limit?: number): Promise<ApiAiDecision[]>;
  explainJunction(junctionId: string): Promise<{ accepted: boolean; reason?: string }>;
  getJunctions(): Promise<ApiJunction[]>;
  getJunctionLinks(): Promise<ApiJunctionLink[]>;
  getJunction(id: string): Promise<ApiJunction>;
  getSnapshot(id: string): Promise<ApiSnapshot>;
  getTiming(id: string): Promise<ApiTimingPlan>;
  updateTiming(id: string, patch: ApiTimingPatch): Promise<ApiTimingPlan>;
  suggestTiming(id: string): Promise<ApiTimingSuggestion>;
  testTiming(id: string, draft: ApiTimingPatch): Promise<ApiTimingTest>;
  undoTiming(id: string): Promise<ApiTimingPlan>;
  getTimingHistory(id: string): Promise<ApiTimingHistoryRow[]>;
  getTimingOverview(): Promise<ApiTimingOverviewRow[]>;
  getEvents(id: string, sinceMs?: number, limit?: number): Promise<ApiEvent[]>;
  getSpark(id: string): Promise<ApiSparkPoint[]>;
  getAnalyticsSummary(window?: AnalyticsWindow, junctionId?: string): Promise<ApiAnalyticsSummary>;
  getAnalyticsKpis(filter?: ApiAnalyticsFilter): Promise<ApiAnalyticsKpis>;
  getAnalyticsTrend(filter?: ApiAnalyticsFilter): Promise<ApiAnalyticsTrendResponse>;
  getAnalyticsHeatmap(filter?: ApiAnalyticsFilter): Promise<ApiAnalyticsHeatmap>;
  getAnalyticsDistributions(filter?: ApiAnalyticsFilter): Promise<ApiAnalyticsDistributions>;
  getAnalyticsJunctions(filter?: ApiAnalyticsFilter): Promise<ApiJunctionStat[]>;
  getAnalyticsAlerts(window?: AnalyticsWindow, junctionId?: string): Promise<ApiAlertsByHour>;
  getAnalyticsSeries(
    window?: AnalyticsWindow,
    bucket?: AnalyticsBucket,
    junctionId?: string
  ): Promise<ApiAnalyticsPoint[]>;
  getHistory(query?: ApiHistoryQuery): Promise<ApiHistoryResponse>;
  getHistoryOverview(junctionId: string, hours?: number): Promise<ApiOverviewPoint[]>;
  getHistoryEvents(query?: ApiHistoryQuery): Promise<ApiHistoryEvent[]>;
  command(id: string, kind: string, body?: unknown): Promise<ApiCommandResult>;
  getInvite(token: string): Promise<ApiInvite>;
  acceptInvite(token: string, password: string): Promise<ApiLoginResponse>;
  getMaintainers(): Promise<ApiMaintainer[]>;
  getMaintainer(id: number): Promise<ApiMaintainerDetail>;
  updateMaintainer(
    id: number,
    patch: {
      fullName?: string | null;
      phone?: string | null;
      title?: string | null;
      zones?: Array<{ zoneId: number; role: 'primary' | 'backup' }>;
      permissions?: string[];
    }
  ): Promise<ApiMaintainerDetail>;
  inviteMaintainer(input: {
    fullName: string;
    username: string;
    email: string;
    phone?: string | null;
    template: 'trainee' | 'technician' | 'senior';
    zones: Array<{ zoneId: number; role: 'primary' | 'backup' }>;
    method: 'link' | 'temp';
  }): Promise<ApiInviteResult>;
  resendInvite(id: number): Promise<{ inviteUrl: string }>;
  suspendMaintainer(id: number): Promise<ApiMaintainerDetail>;
  reactivateMaintainer(id: number): Promise<ApiMaintainerDetail>;
  signOutMaintainer(id: number): Promise<{ socketsDropped: number }>;
  resetMaintainerPassword(id: number): Promise<{ temporaryPassword: string }>;
  deleteMaintainer(id: number, confirm: string): Promise<void>;
  getCoverage(): Promise<ApiZoneCoverage[]>;
  getSchedule(week?: string): Promise<ApiSchedule>;
  saveShifts(
    changes: Array<{ userId: number; day: string; kind: 'M' | 'E' | 'N' | null }>
  ): Promise<{ saved: number }>;
  getLeave(): Promise<
    Array<{ id: string; userId: number; fromDay: string; toDay: string; note: string | null }>
  >;
  addLeave(input: {
    userId: number;
    fromDay: string;
    toDay: string;
    note: string | null;
  }): Promise<{ id: string }>;
  removeLeave(id: string): Promise<void>;
  getMaintainerActivity(filter: {
    from?: string;
    to?: string;
    kind?: string;
    userId?: number;
  }): Promise<ApiActivityEntry[]>;
  getInboxCounts(): Promise<ApiInboxCounts>;
  getInbox(
    folder: ApiInboxFolder,
    opts?: { q?: string; cursor?: number; limit?: number }
  ): Promise<ApiInboxList>;
  getInboxItem(kind: ApiInboxKind, id: string): Promise<ApiInboxItemDetail>;
  markInboxRead(id: string): Promise<void>;
  markInboxReadAll(ids: string[]): Promise<void>;
  approveSuggestion(id: string): Promise<void>;
  rejectSuggestion(id: string, reason: string): Promise<void>;
  snoozeSuggestion(id: string): Promise<void>;
  undoSuggestion(id: string): Promise<{ reverted: number }>;
  undoDecision(id: string): Promise<{ reverted: number }>;
  closeIncident(id: string, note?: string): Promise<void>;
  createWorkOrder(incidentId: string, input: { assigneeTeam: string; text: string }): Promise<void>;
  regenerateBriefing(): Promise<void>;
  getAiStatus(): Promise<ApiAiStatus>;
  getAiConversations(limit?: number): Promise<ApiAiConversation[]>;
  getAiConversation(
    id: string
  ): Promise<{ conversation: ApiAiConversation; messages: ApiAiMessage[] }>;
  getAiAction(id: string): Promise<ApiAssistantAction>;
  listAiActions(conversationId: string): Promise<ApiAssistantAction[]>;
  fixAiAction(id: string, fixId: string): Promise<ApiAssistantAction>;
  approveAiAction(
    id: string,
    input: { typed?: string; fields?: Record<string, string> }
  ): Promise<ApiActionApproval>;
  cancelAiAction(id: string): Promise<ApiAssistantAction>;
  undoAiAction(id: string): Promise<ApiAssistantAction>;
  /** The numbers for a summary card. Never calls the model. */
  getAiSummary(query: ApiSummaryQuery): Promise<ApiSummary>;
  /** This account's saved language and theme. */
  getPreferences(): Promise<ApiPreferences>;
  updatePreferences(patch: { locale?: ApiLocale; theme?: ApiThemeMode }): Promise<ApiPreferences>;
  /** Streams one answer; resolves when the stream ends. */
  streamChat(
    input: ApiChatRequest,
    onEvent: (event: ApiChatEvent) => void,
    signal?: AbortSignal
  ): Promise<void>;
}

/**
 * An inbox item is addressed as `kind:numericId`, shortened to one letter in
 * the URL — `s:12`, `i:3`, `a:55`, `d:9`, `b:2`. The API speaks the full kind.
 */
const KIND_BY_PREFIX: Record<string, ApiInboxKind> = {
  s: 'suggestion',
  i: 'incident',
  a: 'alert',
  d: 'decision',
  b: 'briefing',
  n: 'notice',
};

function inboxKind(prefix: string): ApiInboxKind {
  return KIND_BY_PREFIX[prefix] ?? (prefix as ApiInboxKind);
}

function makeHeaders(token: string | null, hasBody: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (hasBody) h['Content-Type'] = 'application/json';
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

/**
 * Build an encoded query string from an explicit allowlist. The JWT travels
 * only in the Authorization header — never in a URL (where it could end up in
 * browser history, server logs, or Referer headers). Bad values are dropped
 * client-side as defence in depth; the server validates them again.
 */
const SAFE_JUNCTION_ID = /^[a-z0-9_-]{1,32}$/;
const SAFE_WINDOWS = ['15m', '1h', '6h', '24h', '7d'];
const SAFE_MODES = ['fixed', 'actuated', 'ai', 'manual'];
const SAFE_BUCKETS = ['1', '5', '15', '60'];

function safeQuery(params: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (key === 'junction_id') {
      if (typeof value !== 'string' || !SAFE_JUNCTION_ID.test(value)) continue;
    } else if (key === 'window') {
      if (!SAFE_WINDOWS.includes(String(value))) continue;
    } else if (key === 'bucket') {
      if (!SAFE_BUCKETS.includes(String(value))) continue;
    } else if (key === 'hours') {
      if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 168) continue;
    } else if (key === 'limit' || key === 'page') {
      if (!Number.isInteger(value) || Number(value) < 1) continue;
      if (key === 'limit' && Number(value) > 500) continue;
      if (key === 'page' && Number(value) > 200) continue;
    } else if (key === 'from' || key === 'to') {
      if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) continue;
    } else if (key === 'modes') {
      if (typeof value !== 'string') continue;
      const list = value.split(',').filter(Boolean);
      if (list.length === 0 || !list.every((mode) => SAFE_MODES.includes(mode))) continue;
    }
    p.set(key, String(value));
  }
  const encoded = p.toString();
  return encoded ? `?${encoded}` : '';
}

export function createApi(opts: ApiClientOptions): ApiClient {
  const { baseUrl, getToken, fetchImpl = fetch } = opts;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${baseUrl}${path}`;
    const res = await fetchImpl(url, {
      method,
      headers: makeHeaders(getToken(), body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    // A rate limiter or a proxy can answer with plain text; parsing that would
    // throw and hide the real status behind a syntax error.
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const field = (name: 'error' | 'reason'): string | null => {
        if (!json || typeof json !== 'object') return null;
        const value = (json as Record<string, unknown>)[name];
        return value === undefined || value === null ? null : String(value);
      };
      const msg = field('error') || field('reason') || `${method} ${path} failed (${res.status})`;
      throw new ApiError(res.status, msg, json);
    }
    return json as T;
  }

  return {
    login: (email, password) => {
      return call<ApiLoginResponse>('POST', '/api/auth/login', { email, password });
    },
    me: () => call<ApiSession>('GET', '/api/auth/me'),
    getPreferences: async () => {
      const res = await call<{ data: ApiPreferences }>('GET', '/api/me/preferences');
      return res.data;
    },
    updatePreferences: async (patch) => {
      const res = await call<{ data: ApiPreferences }>('PATCH', '/api/me/preferences', patch);
      return res.data;
    },
    changePassword: async (currentPassword, newPassword) => {
      await call<{ ok: true }>('POST', '/api/auth/change-password', {
        currentPassword,
        newPassword,
      });
    },
    listUsers: async () => {
      const res = await call<{ data: ApiAdminUser[] }>('GET', '/api/admin/users');
      return res.data;
    },
    createUser: async (input) => {
      const res = await call<{ data: ApiAdminUser }>('POST', '/api/admin/users', input);
      return res.data;
    },
    setUserSubsystems: async (userId, subsystemIds) => {
      await call<{ data: unknown }>('PUT', `/api/admin/users/${userId}/subsystems`, {
        subsystemIds,
      });
    },
    resetUserPassword: async (userId, password) => {
      await call<{ ok: true }>('POST', `/api/admin/users/${userId}/reset-password`, { password });
    },
    deleteUser: async (userId) => {
      await call<{ ok: true }>('DELETE', `/api/admin/users/${userId}`);
    },
    listSubsystems: async () => {
      const res = await call<{ data: ApiSubsystem[] }>('GET', '/api/admin/subsystems');
      return res.data;
    },
    createSubsystem: async (input) => {
      const res = await call<{ data: ApiSubsystem }>('POST', '/api/admin/subsystems', input);
      return res.data;
    },
    updateSubsystem: async (id, input) => {
      const res = await call<{ data: ApiSubsystem }>('PUT', `/api/admin/subsystems/${id}`, input);
      return res.data;
    },
    assignJunctionSubsystem: async (junctionId, subsystemId) => {
      await call<{ data: unknown }>('PUT', `/api/admin/junctions/${junctionId}/subsystem`, {
        subsystemId,
      });
    },
    getModePerformance: async (window = '1h', junctionId) => {
      const res = await call<{ data: ApiModePerformance[] }>(
        'GET',
        `/api/analytics/modes${safeQuery({ window, junction_id: junctionId })}`
      );
      return res.data;
    },
    getDemandThroughput: async (window = '1h') => {
      const res = await call<{ data: ApiDemandRow[] }>(
        'GET',
        `/api/analytics/demand${safeQuery({ window })}`
      );
      return res.data;
    },
    listExperiments: async () => {
      const res = await call<{ data: ApiExperimentSummary[] }>('GET', '/api/experiments');
      return res.data;
    },
    getExperiment: async (id) => {
      const res = await call<{ data: ApiExperiment }>('GET', `/api/experiments/${id}`);
      return res.data;
    },
    rerunExperiment: async (id) => {
      const res = await call<{ data: ApiExperiment }>('POST', `/api/experiments/${id}/rerun`);
      return res.data;
    },
    createExperiment: async (input) => {
      const res = await call<{ data: ApiExperiment }>('POST', '/api/experiments', input);
      return res.data;
    },
    getFleet: async () => {
      const res = await call<{ data: ApiDevice[] }>('GET', '/api/devices');
      return res.data;
    },
    getAlerts: async (state) => {
      const query = state ? `?state=${state}` : '';
      const res = await call<{ data: ApiAlert[] }>('GET', `/api/alerts${query}`);
      return res.data;
    },
    acknowledgeAlert: async (id, note) => {
      await call<{ ok: true }>('POST', `/api/alerts/${id}/acknowledge`, { note });
    },
    getAiConfig: async () => {
      const res = await call<{ data: ApiAiConfigResponse }>('GET', '/api/ai/config');
      return res.data;
    },
    updateAiConfig: async (patch) => {
      const res = await call<{ data: ApiAiConfigResponse }>('PUT', '/api/ai/config', patch);
      return res.data;
    },
    getAiModels: async (opts = {}) => {
      const query = new URLSearchParams();
      if (opts.provider) query.set('provider', opts.provider);
      if (opts.baseUrl) query.set('baseUrl', opts.baseUrl);
      if (opts.refresh) query.set('refresh', '1');
      const suffix = query.toString() ? `?${query.toString()}` : '';
      const res = await call<{ data: ApiAiCatalogue }>('GET', `/api/ai/models${suffix}`);
      return res.data;
    },

    testAiConnection: async (draft) => {
      const res = await call<{ data: ApiAiTestResult }>(
        'POST',
        '/api/ai/test',
        draft ? { ...draft, apiKey: draft.apiKey || undefined } : {}
      );
      return res.data;
    },
    stopAi: async () => {
      const res = await call<{
        data: { reverted: number; junctions: string[]; config: ApiAiConfigResponse };
      }>('POST', '/api/ai/stop');
      return res.data;
    },
    getAiPerformance: async (window = '24h') => {
      const res = await call<{ data: ApiAiPerformance }>(
        'GET',
        `/api/ai/performance${safeQuery({ window })}`
      );
      return res.data;
    },
    getAiConfigHistory: async (limit = 50) => {
      const res = await call<{ data: ApiAiConfigChange[] }>(
        'GET',
        `/api/ai/config/history?limit=${limit}`
      );
      return res.data;
    },
    getAiDecisions: async (junctionId, limit = 5) => {
      const res = await call<{ data: ApiAiDecision[] }>(
        'GET',
        `/api/ai/decisions/${junctionId}?limit=${limit}`
      );
      return res.data;
    },
    explainJunction: async (junctionId) => {
      const res = await call<{ data: { accepted: boolean; reason?: string } }>(
        'POST',
        `/api/ai/explain/${junctionId}`
      );
      return res.data;
    },
    getAudit: async (limit = 50, offset = 0) => {
      const res = await call<{ data: ApiAuditEntry[] }>(
        'GET',
        `/api/audit?limit=${limit}&offset=${offset}`
      );
      return res.data;
    },
    getJunctions: async () => {
      const res = await call<{ data: ApiJunction[] }>('GET', '/api/junctions');
      return res.data;
    },
    getJunctionLinks: async () => {
      const res = await call<{ data: ApiJunctionLink[] }>('GET', '/api/junctions/links');
      return res.data;
    },
    getJunction: async (id) => {
      const res = await call<{ data: ApiJunction }>('GET', `/api/junctions/${id}`);
      return res.data;
    },
    getSnapshot: async (id) => {
      const res = await call<{ data: ApiSnapshot }>('GET', `/api/junctions/${id}/snapshot`);
      return res.data;
    },
    getTiming: async (id) => {
      const res = await call<{ data: ApiTimingPlan }>('GET', `/api/junctions/${id}/timing`);
      return res.data;
    },
    updateTiming: async (id, patch) => {
      const res = await call<{ data: ApiTimingPlan }>('PUT', `/api/junctions/${id}/timing`, patch);
      return res.data;
    },
    suggestTiming: async (id) => {
      const res = await call<{ data: ApiTimingSuggestion }>(
        'GET',
        `/api/junctions/${id}/timing/suggest`
      );
      return res.data;
    },
    testTiming: async (id, draft) => {
      const res = await call<{ data: ApiTimingTest }>(
        'POST',
        `/api/junctions/${id}/timing/test`,
        draft
      );
      return res.data;
    },
    undoTiming: async (id) => {
      const res = await call<{ data: ApiTimingPlan }>(
        'POST',
        `/api/junctions/${id}/timing/undo`,
        {}
      );
      return res.data;
    },
    getTimingHistory: async (id) => {
      const res = await call<{ data: ApiTimingHistoryRow[] }>(
        'GET',
        `/api/junctions/${id}/timing/history`
      );
      return res.data;
    },
    getTimingOverview: async () => {
      const res = await call<{ data: ApiTimingOverviewRow[] }>('GET', '/api/timing/overview');
      return res.data;
    },
    getEvents: async (id, sinceMs = 0, limit = 70) => {
      const res = await call<{ data: ApiEvent[] }>(
        'GET',
        `/api/telemetry/junction/${id}/events?sinceMs=${sinceMs}&limit=${limit}`
      );
      return res.data;
    },
    getSpark: async (id) => {
      const res = await call<{ data: ApiSparkPoint[] }>(
        'GET',
        `/api/telemetry/junction/${id}/spark`
      );
      return res.data;
    },
    getAnalyticsSummary: async (window = '1h', junctionId) => {
      const res = await call<{ data: ApiAnalyticsSummary }>(
        'GET',
        `/api/analytics/summary${safeQuery({ window, junction_id: junctionId })}`
      );
      return res.data;
    },
    getAnalyticsSeries: async (window = '1h', bucket = '15', junctionId) => {
      const res = await call<{ data: ApiAnalyticsPoint[] }>(
        'GET',
        `/api/analytics/series${safeQuery({ window, bucket, junction_id: junctionId })}`
      );
      return res.data;
    },
    getAnalyticsKpis: async (filter = {}) => {
      const res = await call<{ data: ApiAnalyticsKpis }>(
        'GET',
        `/api/analytics/kpis${safeQuery({
          window: filter.window,
          junction_id: filter.junctionId,
          modes: filter.modes?.join(','),
        })}`
      );
      return res.data;
    },
    getAnalyticsTrend: (filter = {}) =>
      call<ApiAnalyticsTrendResponse>(
        'GET',
        `/api/analytics/trend${safeQuery({
          window: filter.window,
          junction_id: filter.junctionId,
          modes: filter.modes?.join(','),
        })}`
      ),
    getAnalyticsHeatmap: async (filter = {}) => {
      const res = await call<{ data: ApiAnalyticsHeatmap }>(
        'GET',
        `/api/analytics/heatmap${safeQuery({
          window: filter.window,
          junction_id: filter.junctionId,
          modes: filter.modes?.join(','),
        })}`
      );
      return res.data;
    },
    getAnalyticsDistributions: async (filter = {}) => {
      const res = await call<{ data: ApiAnalyticsDistributions }>(
        'GET',
        `/api/analytics/distributions${safeQuery({
          window: filter.window,
          junction_id: filter.junctionId,
          modes: filter.modes?.join(','),
        })}`
      );
      return res.data;
    },
    getAnalyticsJunctions: async (filter = {}) => {
      const res = await call<{ data: ApiJunctionStat[] }>(
        'GET',
        `/api/analytics/junctions${safeQuery({
          window: filter.window,
          junction_id: filter.junctionId,
          modes: filter.modes?.join(','),
        })}`
      );
      return res.data;
    },
    getAnalyticsAlerts: async (window = '24h', junctionId) => {
      const res = await call<{ data: ApiAlertsByHour }>(
        'GET',
        `/api/analytics/alerts${safeQuery({ window, junction_id: junctionId })}`
      );
      return res.data;
    },
    getHistory: (query = {}) =>
      call<ApiHistoryResponse>(
        'GET',
        `/api/history${safeQuery({
          junction_id: query.junctionId,
          limit: query.limit,
          page: query.page,
          from: query.from,
          to: query.to,
        })}`
      ),
    getHistoryOverview: async (junctionId, hours = 24) => {
      const res = await call<{ data: ApiOverviewPoint[] }>(
        'GET',
        `/api/history/overview${safeQuery({ junction_id: junctionId, hours })}`
      );
      return res.data;
    },
    getHistoryEvents: async (query = {}) => {
      const res = await call<{ data: ApiHistoryEvent[] }>(
        'GET',
        `/api/history/events${safeQuery({
          junction_id: query.junctionId,
          limit: query.limit,
          from: query.from,
          to: query.to,
        })}`
      );
      return res.data;
    },
    command: (id, kind, body) =>
      call<ApiCommandResult>('POST', `/api/commands/${id}/${kind}`, body ?? {}),

    getInvite: async (token) => {
      const res = await call<{ data: ApiInvite }>(
        'GET',
        `/api/invite/${encodeURIComponent(token)}`
      );
      return res.data;
    },

    acceptInvite: async (token, password) => {
      return call<ApiLoginResponse>('POST', `/api/invite/${encodeURIComponent(token)}`, {
        password,
      });
    },

    getMaintainers: async () => {
      const res = await call<{ data: ApiMaintainer[] }>('GET', '/api/admin/maintainers');
      return res.data;
    },

    getMaintainer: async (id) => {
      const res = await call<{ data: ApiMaintainerDetail }>('GET', `/api/admin/maintainers/${id}`);
      return res.data;
    },

    updateMaintainer: async (id, patch) => {
      const res = await call<{ data: ApiMaintainerDetail }>(
        'PATCH',
        `/api/admin/maintainers/${id}`,
        patch
      );
      return res.data;
    },

    inviteMaintainer: async (input) => {
      const res = await call<{ data: ApiInviteResult }>(
        'POST',
        '/api/admin/maintainers/invite',
        input
      );
      return res.data;
    },

    resendInvite: async (id) => {
      const res = await call<{ data: { inviteUrl: string } }>(
        'POST',
        `/api/admin/maintainers/${id}/invite/resend`,
        {}
      );
      return res.data;
    },

    suspendMaintainer: async (id) => {
      const res = await call<{ data: ApiMaintainerDetail }>(
        'POST',
        `/api/admin/maintainers/${id}/suspend`,
        {}
      );
      return res.data;
    },

    reactivateMaintainer: async (id) => {
      const res = await call<{ data: ApiMaintainerDetail }>(
        'POST',
        `/api/admin/maintainers/${id}/reactivate`,
        {}
      );
      return res.data;
    },

    signOutMaintainer: async (id) => {
      const res = await call<{ data: { socketsDropped: number } }>(
        'POST',
        `/api/admin/maintainers/${id}/sign-out-everywhere`,
        {}
      );
      return res.data;
    },

    resetMaintainerPassword: async (id) => {
      const res = await call<{ data: { temporaryPassword: string } }>(
        'POST',
        `/api/admin/maintainers/${id}/reset-password`,
        {}
      );
      return res.data;
    },

    deleteMaintainer: async (id, confirm) => {
      await call<{ ok: true }>('DELETE', `/api/admin/maintainers/${id}`, { confirm });
    },

    getCoverage: async () => {
      const res = await call<{ data: ApiZoneCoverage[] }>('GET', '/api/admin/coverage');
      return res.data;
    },

    getSchedule: async (week) => {
      const suffix = week ? `?week=${encodeURIComponent(week)}` : '';
      const res = await call<{ data: ApiSchedule }>('GET', `/api/admin/shifts${suffix}`);
      return res.data;
    },

    saveShifts: async (changes) => {
      const res = await call<{ data: { saved: number } }>('PUT', '/api/admin/shifts', { changes });
      return res.data;
    },

    getLeave: async () => {
      const res = await call<{
        data: Array<{
          id: string;
          userId: number;
          fromDay: string;
          toDay: string;
          note: string | null;
        }>;
      }>('GET', '/api/admin/leave');
      return res.data;
    },

    addLeave: async (input) => {
      const res = await call<{ data: { id: string } }>('POST', '/api/admin/leave', input);
      return res.data;
    },

    removeLeave: async (id) => {
      await call<{ ok: true }>('DELETE', `/api/admin/leave/${id}`);
    },

    getMaintainerActivity: async (filter) => {
      const query = new URLSearchParams();
      if (filter.from) query.set('from', filter.from);
      if (filter.to) query.set('to', filter.to);
      if (filter.kind) query.set('kind', filter.kind);
      if (filter.userId) query.set('userId', String(filter.userId));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      const res = await call<{ data: ApiActivityEntry[] }>(
        'GET',
        `/api/admin/maintainers/activity${suffix}`
      );
      return res.data;
    },

    getInboxCounts: async () => {
      const res = await call<{ data: ApiInboxCounts }>('GET', '/api/inbox/counts');
      return res.data;
    },

    getInbox: async (folder, opts = {}) => {
      const query = new URLSearchParams({ folder });
      if (opts.q) query.set('q', opts.q);
      if (opts.cursor) query.set('cursor', String(opts.cursor));
      if (opts.limit) query.set('limit', String(opts.limit));
      const res = await call<{ data: ApiInboxList }>('GET', `/api/inbox?${query.toString()}`);
      return res.data;
    },

    getInboxItem: async (kind, id) => {
      const res = await call<{ data: ApiInboxItemDetail }>(
        'GET',
        `/api/inbox/item/${inboxKind(kind)}/${encodeURIComponent(id)}`
      );
      return res.data;
    },

    markInboxRead: async (id) => {
      const [prefix, numericId] = id.split(':');
      await call<{ ok: true }>('POST', '/api/inbox/read', {
        kind: inboxKind(prefix),
        id: Number(numericId),
      });
    },

    markInboxReadAll: async (ids) => {
      await call<{ data: unknown }>('POST', '/api/inbox/read-all', {
        ids: ids.map((id) => {
          const [prefix, numericId] = id.split(':');
          return `${inboxKind(prefix)}:${numericId}`;
        }),
      });
    },

    approveSuggestion: async (id) => {
      await call<{ data: unknown }>('POST', `/api/inbox/suggestions/${id}/approve`, {});
    },

    rejectSuggestion: async (id, reason) => {
      await call<{ data: unknown }>('POST', `/api/inbox/suggestions/${id}/reject`, { reason });
    },

    snoozeSuggestion: async (id) => {
      await call<{ data: unknown }>('POST', `/api/inbox/suggestions/${id}/snooze`, {});
    },

    undoSuggestion: async (id) => {
      const res = await call<{ reverted: number }>('POST', `/api/inbox/suggestions/${id}/undo`, {});
      return { reverted: res.reverted };
    },

    undoDecision: async (id) => {
      const res = await call<{ data: { reverted: number } }>(
        'POST',
        `/api/inbox/decisions/${id}/undo`,
        {}
      );
      return res.data;
    },

    closeIncident: async (id, note) => {
      await call<{ data: unknown }>('POST', `/api/inbox/incidents/${id}/close`, {
        ...(note ? { note } : {}),
      });
    },

    createWorkOrder: async (incidentId, input) => {
      await call<{ data: unknown }>('POST', `/api/inbox/incidents/${incidentId}/work-order`, input);
    },

    regenerateBriefing: async () => {
      await call<{ data: unknown }>('POST', '/api/inbox/briefings', {});
    },

    getAiStatus: async () => {
      const res = await call<{ data: ApiAiStatus }>('GET', '/api/ai/status');
      return res.data;
    },

    getAiConversations: async (limit = 10) => {
      const res = await call<{ data: ApiAiConversation[] }>(
        'GET',
        `/api/ai/conversations?limit=${limit}`
      );
      return res.data;
    },

    getAiConversation: async (id) => {
      const res = await call<{
        data: { conversation: ApiAiConversation; messages: ApiAiMessage[] };
      }>('GET', `/api/ai/conversations/${encodeURIComponent(id)}`);
      return res.data;
    },

    getAiAction: async (id) => {
      const res = await call<{ data: ApiAssistantAction }>(
        'GET',
        `/api/ai/actions/${encodeURIComponent(id)}`
      );
      return res.data;
    },

    listAiActions: async (conversationId) => {
      const res = await call<{ data: ApiAssistantAction[] }>(
        'GET',
        `/api/ai/actions?conversationId=${encodeURIComponent(conversationId)}`
      );
      return res.data;
    },

    fixAiAction: async (id, fixId) => {
      const res = await call<{ data: ApiAssistantAction }>(
        'POST',
        `/api/ai/actions/${encodeURIComponent(id)}/fix`,
        { fixId }
      );
      return res.data;
    },

    approveAiAction: async (id, input) => {
      const res = await call<{ data: ApiActionApproval }>(
        'POST',
        `/api/ai/actions/${encodeURIComponent(id)}/approve`,
        input
      );
      return res.data;
    },

    cancelAiAction: async (id) => {
      const res = await call<{ data: ApiAssistantAction }>(
        'POST',
        `/api/ai/actions/${encodeURIComponent(id)}/cancel`,
        {}
      );
      return res.data;
    },

    undoAiAction: async (id) => {
      const res = await call<{ data: ApiAssistantAction }>(
        'POST',
        `/api/ai/actions/${encodeURIComponent(id)}/undo`,
        {}
      );
      return res.data;
    },

    getAiSummary: async (query) => {
      const params = new URLSearchParams({ preset: query.preset });
      if (query.date) params.set('date', query.date);
      if (query.from) params.set('from', query.from);
      if (query.to) params.set('to', query.to);
      const res = await call<{ data: ApiSummary }>('GET', `/api/ai/summary?${params.toString()}`);
      return res.data;
    },

    streamChat: async (input, onEvent, signal) => {
      const res = await fetchImpl(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: makeHeaders(getToken(), true),
        body: JSON.stringify(input),
        signal,
      });

      if (!res.ok || !res.body) {
        const text = await res.text();
        let message = `POST /api/ai/chat failed (${res.status})`;
        try {
          const parsed = JSON.parse(text) as { error?: string };
          if (parsed.error) message = parsed.error;
        } catch {
          // A plain-text body is a proxy or limiter answering, not the API.
        }
        throw new ApiError(res.status, message, text);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // Frames are separated by a blank line; a partial frame waits for more.
        let split = buffer.indexOf('\n\n');
        while (split !== -1) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const lines = frame.split('\n');
          const data = lines
            .find((line) => line.startsWith('data:'))
            ?.slice(5)
            .trim();
          // The event's name travels in the `event:` line, not in the payload,
          // so it is merged in here — the payload alone says nothing about
          // what kind of event it is.
          const name = lines
            .find((line) => line.startsWith('event:'))
            ?.slice(6)
            .trim();
          if (data) {
            try {
              const payload = JSON.parse(data) as Record<string, unknown>;
              onEvent({ type: name ?? 'message', ...payload } as ApiChatEvent);
            } catch {
              // A frame that is not JSON is not an event; the next one is.
            }
          }
          split = buffer.indexOf('\n\n');
        }
      }
    },
  };
}
