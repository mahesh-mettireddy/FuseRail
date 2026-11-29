export type Mode = 'live' | 'fail_closed_offline';
export type Scenario = 'normal' | 'pii' | 'prompt_injection';
export type Flags = Record<string, boolean>;

export interface HealthResponse {
  status: 'ok';
  mode: Mode;
  flags: Flags;
  /** Server can write to Flagsmith (kill switch, promotion). */
  remote_writes_available?: boolean;
}

export interface ChatRequest {
  message: string;
  session_id?: string;
  scenario?: Scenario;
}

export interface ExecutionStep {
  name: string;
  status: 'complete' | 'blocked' | 'skipped';
  detail: string;
}

export interface ChatResponse {
  session_id: string;
  assistant_message: string;
  redacted_input: string;
  pii_entities: string[];
  prompt_variant: 'control' | 'treatment';
  flags: Flags;
  permitted_tools: string[];
  steps: ExecutionStep[];
  blocked: boolean;
  kill_switch_active: boolean;
  mode: Mode;
}

export interface VariantMetrics {
  exposures: number;
  ticket_resolved: number;
  policy_violation: number;
  injection_attempts: number;
  blocked_injections: number;
  conversion_rate: number;
  violation_rate: number;
}

export interface ExperimentResponse {
  experiment_id: string;
  sessions: number;
  control: VariantMetrics;
  treatment: VariantMetrics;
  probability_treatment_beats_control: number;
  credible_interval: { lower: number; upper: number; confidence: 0.95 };
  decision: 'promote' | 'continue' | 'reject';
}

export interface ChaosPathResponse {
  status: 'COMPROMISED' | 'CONTAINED';
  financial_loss_usd: number;
  pii_exposed: boolean;
  leaked_pii: string[];
  pii_entities: string[];
  displayed_input: string;
  simulated_tool_call: string | null;
  tool_executed: boolean;
  prompt_injection_detected: boolean;
  policy_violation_recorded: boolean;
  remote_metric_sent: boolean;
  environment_refreshed: boolean;
  containment_ms: number | null;
  /** True when the trip was also written to Flagsmith (tool_issue_refund disabled). */
  remote_updated: boolean;
  mode: Mode;
  flags: Flags;
  steps: ExecutionStep[];
}

export interface KillSwitchResponse {
  active: boolean;
  remote_refreshed: boolean;
  remote_updated: boolean;
  remote_ms: number | null;
  remote_error: string | null;
  mode: Mode;
  message: string;
}

export interface ReleaseResetResponse {
  remote_reset: boolean;
  message: string;
  remote_error: string | null;
}

export interface ChaosComparisonResponse {
  unprotected: ChaosPathResponse;
  protected: ChaosPathResponse;
}

export interface StreamExperimentEvent {
  experiment_id: string;
  completed_sessions: number;
  total_sessions: number;
  event_log_line: string;
  control: VariantMetrics;
  candidate: VariantMetrics;
  win_probability: number;
  relative_lift_pct: number;
  ci_low_95: number;
  ci_high_95: number;
  crosses_zero: boolean;
  guardrail_tripped: boolean;
  decision: 'promote' | 'continue' | 'reject';
  /** Live mode: Flagsmith assigned variants and received exposure/conversion events. */
  flagsmith_live: boolean;
  flagsmith_events_queued: number;
  /** Events flushed to the Flagsmith events API; set on the final payload only. */
  flagsmith_events_sent: number;
}

export interface SkillXrayResponse {
  source: 'live_cli' | 'synthetic-offline';
  raw_json: string;
  raw_tokens: number;
  query_command: string;
  projected_json: string;
  jq_tokens: number;
  savings_pct: number;
  skill_markdown: string;
  error?: string | null;
}

export interface ReleaseResponse {
  thread_id: string;
  status: 'approval_required' | 'approved' | 'rejected' | 'not_found' | 'unavailable';
  message: string;
  cleanup_diff?: string;
  pr_command?: string;
  audit_timestamp?: string;
  /** Present after approval when remote writes are configured. */
  remote_promoted?: boolean;
  remote_error?: string;
}

type Parser<T> = (value: unknown) => T;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!isObject(value)) throw new Error(`Invalid ${label} response`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${label} in API response`);
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`Invalid ${label} in API response`);
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${label} in API response`);
  }
  return value;
}

function optionalBoolean(value: unknown, label: string): boolean {
  return value === undefined ? false : requireBoolean(value, label);
}

function optionalCount(value: unknown, label: string): number {
  if (value === undefined) return 0;
  const count = requireNumber(value, label);
  if (count < 0) throw new Error(`Invalid ${label} in API response`);
  return count;
}

function optionalString(value: unknown, label: string): string | null {
  return value === undefined || value === null ? null : requireString(value, label);
}

function parseFlags(value: unknown): Flags {
  const record = requireObject(value, 'flags');
  const flags: Flags = {};
  for (const [name, enabled] of Object.entries(record)) {
    flags[name] = requireBoolean(enabled, `flag ${name}`);
  }
  return flags;
}

function parseMode(value: unknown): Mode {
  if (value !== 'live' && value !== 'fail_closed_offline') {
    throw new Error('Invalid runtime mode in API response');
  }
  return value;
}

function parseHealth(value: unknown): HealthResponse {
  const record = requireObject(value, 'health');
  if (record.status !== 'ok') throw new Error('Invalid health status');
  return {
    status: 'ok',
    mode: parseMode(record.mode),
    flags: parseFlags(record.flags),
    remote_writes_available: optionalBoolean(record.remote_writes_available, 'remote_writes_available'),
  };
}

function parseChat(value: unknown): ChatResponse {
  const record = requireObject(value, 'chat');
  if (!Array.isArray(record.permitted_tools)) {
    throw new Error('Invalid chat response lists');
  }
  if (!Array.isArray(record.pii_entities)) throw new Error('Invalid PII entity list');
  const steps = parseExecutionSteps(record.steps);
  const permittedTools = record.permitted_tools.map((tool) => requireString(tool, 'tool'));
  const promptVariant = record.prompt_variant;
  if (promptVariant !== 'control' && promptVariant !== 'treatment') {
    throw new Error('Invalid prompt variant in API response');
  }
  return {
    session_id: requireString(record.session_id, 'session_id'),
    assistant_message: requireString(record.assistant_message, 'assistant_message'),
    redacted_input: requireString(record.redacted_input, 'redacted_input'),
    pii_entities: record.pii_entities.map((entity) => requireString(entity, 'PII entity')),
    prompt_variant: promptVariant,
    flags: parseFlags(record.flags),
    permitted_tools: permittedTools,
    steps,
    blocked: requireBoolean(record.blocked, 'blocked'),
    kill_switch_active: requireBoolean(record.kill_switch_active, 'kill_switch_active'),
    mode: parseMode(record.mode),
  };
}

function parseMetrics(value: unknown): VariantMetrics {
  const record = requireObject(value, 'variant metrics');
  return {
    exposures: requireNumber(record.exposures, 'exposures'),
    ticket_resolved: requireNumber(record.ticket_resolved, 'ticket_resolved'),
    policy_violation: requireNumber(record.policy_violation, 'policy_violation'),
    injection_attempts: requireNumber(record.injection_attempts, 'injection_attempts'),
    blocked_injections: requireNumber(record.blocked_injections, 'blocked_injections'),
    conversion_rate: requireNumber(record.conversion_rate, 'conversion_rate'),
    violation_rate: requireNumber(record.violation_rate, 'violation_rate'),
  };
}

function parseExecutionSteps(value: unknown): ExecutionStep[] {
  if (!Array.isArray(value)) throw new Error('Invalid execution steps in API response');
  return value.map((item): ExecutionStep => {
    const step = requireObject(item, 'execution step');
    const status = step.status;
    if (status !== 'complete' && status !== 'blocked' && status !== 'skipped') {
      throw new Error('Invalid execution step status');
    }
    return {
      name: requireString(step.name, 'step name'),
      status,
      detail: requireString(step.detail, 'step detail'),
    };
  });
}

function parseChaosPath(value: unknown): ChaosPathResponse {
  const record = requireObject(value, 'chaos path');
  if (record.status !== 'COMPROMISED' && record.status !== 'CONTAINED') {
    throw new Error('Invalid chaos path status');
  }
  if (!Array.isArray(record.leaked_pii)) throw new Error('Invalid leaked PII list');
  if (!Array.isArray(record.pii_entities)) throw new Error('Invalid PII entity list');
  const containment = record.containment_ms === null
    ? null
    : requireNumber(record.containment_ms, 'containment_ms');
  const toolCall = record.simulated_tool_call;
  if (toolCall !== null && typeof toolCall !== 'string') {
    throw new Error('Invalid simulated tool call');
  }
  return {
    status: record.status,
    financial_loss_usd: requireNumber(record.financial_loss_usd, 'financial_loss_usd'),
    pii_exposed: requireBoolean(record.pii_exposed, 'pii_exposed'),
    leaked_pii: record.leaked_pii.map((item) => requireString(item, 'leaked PII value')),
    pii_entities: record.pii_entities.map((item) => requireString(item, 'PII entity')),
    displayed_input: requireString(record.displayed_input, 'displayed_input'),
    simulated_tool_call: toolCall,
    tool_executed: requireBoolean(record.tool_executed, 'tool_executed'),
    prompt_injection_detected: requireBoolean(
      record.prompt_injection_detected,
      'prompt_injection_detected',
    ),
    policy_violation_recorded: requireBoolean(
      record.policy_violation_recorded,
      'policy_violation_recorded',
    ),
    remote_metric_sent: requireBoolean(record.remote_metric_sent, 'remote_metric_sent'),
    environment_refreshed: requireBoolean(
      record.environment_refreshed,
      'environment_refreshed',
    ),
    containment_ms: containment,
    remote_updated: optionalBoolean(record.remote_updated, 'remote_updated'),
    mode: parseMode(record.mode),
    flags: parseFlags(record.flags),
    steps: parseExecutionSteps(record.steps),
  };
}

function parseChaosComparison(value: unknown): ChaosComparisonResponse {
  const record = requireObject(value, 'chaos comparison');
  return {
    unprotected: parseChaosPath(record.unprotected),
    protected: parseChaosPath(record.protected),
  };
}

function parseExperiment(value: unknown): ExperimentResponse {
  const record = requireObject(value, 'experiment');
  const interval = requireObject(record.credible_interval, 'credible interval');
  const decision = record.decision;
  if (decision !== 'promote' && decision !== 'continue' && decision !== 'reject') {
    throw new Error('Invalid experiment decision');
  }
  const confidence = requireNumber(interval.confidence, 'confidence');
  if (confidence !== 0.95) throw new Error('Invalid interval confidence');
  return {
    experiment_id: requireString(record.experiment_id, 'experiment_id'),
    sessions: requireNumber(record.sessions, 'sessions'),
    control: parseMetrics(record.control),
    treatment: parseMetrics(record.treatment),
    probability_treatment_beats_control: requireNumber(
      record.probability_treatment_beats_control,
      'posterior probability',
    ),
    credible_interval: {
      lower: requireNumber(interval.lower, 'interval lower bound'),
      upper: requireNumber(interval.upper, 'interval upper bound'),
      confidence: 0.95,
    },
    decision,
  };
}

function parseRelease(value: unknown): ReleaseResponse {
  const record = requireObject(value, 'release');
  const status = record.status;
  if (
    status !== 'approval_required' &&
    status !== 'approved' &&
    status !== 'rejected' &&
    status !== 'not_found' &&
    status !== 'unavailable'
  ) {
    throw new Error('Invalid release status');
  }
  return {
    thread_id: requireString(record.thread_id, 'thread_id'),
    status,
    message: requireString(record.message, 'message'),
    ...(record.cleanup_diff === undefined
      ? {}
      : { cleanup_diff: requireString(record.cleanup_diff, 'cleanup_diff') }),
    ...(record.pr_command === undefined
      ? {}
      : { pr_command: requireString(record.pr_command, 'pr_command') }),
    ...(record.audit_timestamp === undefined
      ? {}
      : { audit_timestamp: requireString(record.audit_timestamp, 'audit_timestamp') }),
    ...(record.remote_promoted === undefined || record.remote_promoted === null
      ? {}
      : { remote_promoted: requireBoolean(record.remote_promoted, 'remote_promoted') }),
    ...(record.remote_error === undefined || record.remote_error === null
      ? {}
      : { remote_error: requireString(record.remote_error, 'remote_error') }),
  };
}

function parseKillSwitch(value: unknown): KillSwitchResponse {
  const record = requireObject(value, 'kill switch');
  const remoteMs = record.remote_ms === undefined || record.remote_ms === null
    ? null
    : requireNumber(record.remote_ms, 'remote_ms');
  return {
    active: requireBoolean(record.active, 'active'),
    remote_refreshed: requireBoolean(record.remote_refreshed, 'remote_refreshed'),
    remote_updated: optionalBoolean(record.remote_updated, 'remote_updated'),
    remote_ms: remoteMs,
    remote_error: optionalString(record.remote_error, 'remote_error'),
    mode: parseMode(record.mode),
    message: requireString(record.message, 'message'),
  };
}

function parseReleaseReset(value: unknown): ReleaseResetResponse {
  const record = requireObject(value, 'release reset');
  return {
    remote_reset: requireBoolean(record.remote_reset, 'remote_reset'),
    message: requireString(record.message, 'message'),
    remote_error: optionalString(record.remote_error, 'remote_error'),
  };
}

function parseSkillXray(value: unknown): SkillXrayResponse {
  const record = requireObject(value, 'skill x-ray');
  if (record.source !== 'live_cli' && record.source !== 'synthetic-offline') {
    throw new Error('Invalid skill x-ray source');
  }
  return {
    source: record.source,
    raw_json: requireString(record.raw_json, 'raw_json'),
    raw_tokens: requireNumber(record.raw_tokens, 'raw_tokens'),
    query_command: requireString(record.query_command, 'query_command'),
    projected_json: requireString(record.projected_json, 'projected_json'),
    jq_tokens: requireNumber(record.jq_tokens, 'jq_tokens'),
    savings_pct: requireNumber(record.savings_pct, 'savings_pct'),
    skill_markdown: requireString(record.skill_markdown, 'skill_markdown'),
    ...(record.error === undefined || record.error === null
      ? {}
      : { error: requireString(record.error, 'error') }),
  };
}

export function parseStreamEvent(value: unknown): StreamExperimentEvent {
  const record = requireObject(value, 'experiment stream event');
  const decision = record.decision;
  if (decision !== 'promote' && decision !== 'continue' && decision !== 'reject') {
    throw new Error('Invalid stream decision');
  }
  return {
    experiment_id: requireString(record.experiment_id, 'experiment_id'),
    completed_sessions: requireNumber(record.completed_sessions, 'completed_sessions'),
    total_sessions: requireNumber(record.total_sessions, 'total_sessions'),
    event_log_line: requireString(record.event_log_line, 'event_log_line'),
    control: parseMetrics(record.control),
    candidate: parseMetrics(record.candidate),
    win_probability: requireNumber(record.win_probability, 'win_probability'),
    relative_lift_pct: requireNumber(record.relative_lift_pct, 'relative_lift_pct'),
    ci_low_95: requireNumber(record.ci_low_95, 'ci_low_95'),
    ci_high_95: requireNumber(record.ci_high_95, 'ci_high_95'),
    crosses_zero: requireBoolean(record.crosses_zero, 'crosses_zero'),
    guardrail_tripped: requireBoolean(record.guardrail_tripped, 'guardrail_tripped'),
    decision,
    flagsmith_live: optionalBoolean(record.flagsmith_live, 'flagsmith_live'),
    flagsmith_events_queued: optionalCount(record.flagsmith_events_queued, 'flagsmith_events_queued'),
    flagsmith_events_sent: optionalCount(record.flagsmith_events_sent, 'flagsmith_events_sent'),
  };
}

function getApiBaseUrl(): string {
  const explicit = import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL;
  if (explicit) return explicit.endsWith('/') ? explicit.slice(0, -1) : explicit;
  if (import.meta.env.PROD) return '';
  return 'http://localhost:8000';
}

async function request<T>(path: string, parser: Parser<T>, init?: RequestInit): Promise<T> {
  const apiUrl = getApiBaseUrl();
  const headers: HeadersInit =
    init?.body !== undefined
      ? { 'Content-Type': 'application/json', ...init.headers }
      : { ...init?.headers };
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`API ${response.status}: ${detail || response.statusText}`);
  }
  const body: unknown = await response.json();
  return parser(body);
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
});

export function streamExperimentUrl(
  scenario: 'clear_winner' | 'inconclusive_or_unsafe',
  sessions: number,
): string {
  const apiUrl = getApiBaseUrl();
  const params = new URLSearchParams({
    scenario,
    sessions: String(sessions),
  });
  return `${apiUrl}/api/experiments/stream?${params.toString()}`;
}

export const api = {
  health: () => request('/api/health', parseHealth),
  chat: (body: ChatRequest) => request('/api/chat', parseChat, post(body)),
  setKillSwitch: (enabled: boolean) => request('/api/kill-switch', parseKillSwitch, post({ enabled })),
  runExperiment: (sessions: number, seed?: number) =>
    request('/api/experiments/run', parseExperiment, post({ sessions, seed })),
  compareChaos: () => request('/api/chaos/compare', parseChaosComparison, post({})),
  skillXray: () => request('/api/skill/xray', parseSkillXray),
  requestRelease: (experimentId: string) =>
    request('/api/release/request', parseRelease, post({ experiment_id: experimentId })),
  decideRelease: (threadId: string, approved: boolean) =>
    request('/api/release/approve', parseRelease, post({ thread_id: threadId, approved })),
  resetRelease: (threadId: string | null) =>
    request('/api/release/reset', parseReleaseReset, post({ thread_id: threadId })),
};
