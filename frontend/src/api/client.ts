export type Mode = 'live' | 'fail_closed_offline';
export type Scenario = 'normal' | 'pii' | 'prompt_injection';
export type Flags = Record<string, boolean>;

export interface HealthResponse {
  status: 'ok';
  mode: Mode;
  flags: Flags;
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

export interface ReleaseResponse {
  thread_id: string;
  status: 'approval_required' | 'approved' | 'rejected' | 'not_found' | 'unavailable';
  message: string;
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
  return { status: 'ok', mode: parseMode(record.mode), flags: parseFlags(record.flags) };
}

function parseChat(value: unknown): ChatResponse {
  const record = requireObject(value, 'chat');
  if (!Array.isArray(record.steps) || !Array.isArray(record.permitted_tools)) {
    throw new Error('Invalid chat response lists');
  }
  if (!Array.isArray(record.pii_entities)) throw new Error('Invalid PII entity list');
  const steps = record.steps.map((item): ExecutionStep => {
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
  };
}

async function request<T>(path: string, parser: Parser<T>, init?: RequestInit): Promise<T> {
  const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:8000';
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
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

export const api = {
  health: () => request('/api/health', parseHealth),
  chat: (body: ChatRequest) => request('/api/chat', parseChat, post(body)),
  setKillSwitch: (enabled: boolean) =>
    request('/api/kill-switch', (value) => {
      const record = requireObject(value, 'kill switch');
      return {
        active: requireBoolean(record.active, 'active'),
        mode: parseMode(record.mode),
        message: requireString(record.message, 'message'),
      };
    }, post({ enabled })),
  runExperiment: (sessions: number, seed?: number) =>
    request('/api/experiments/run', parseExperiment, post({ sessions, seed })),
  requestRelease: (experimentId: string) =>
    request('/api/release/request', parseRelease, post({ experiment_id: experimentId })),
  decideRelease: (threadId: string, approved: boolean) =>
    request('/api/release/approve', parseRelease, post({ thread_id: threadId, approved })),
};
