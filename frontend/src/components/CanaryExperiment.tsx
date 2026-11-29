import { ArrowRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ExperimentResponse, StreamExperimentEvent, VariantMetrics } from '../api/client';
import { pct, signed } from '../lib/format';
import { Button, Callout, Card, focusRing, PageHeader, SectionLabel, Tag, type Tone } from './ui';

type ArenaScenario = 'clear_winner' | 'inconclusive_or_unsafe';

interface CanaryExperimentProps {
  result: ExperimentResponse | null;
  loading: boolean;
  error: string;
  onRun: () => void;
  scenario: ArenaScenario;
  onScenarioChange: (scenario: ArenaScenario) => void;
  liveEvent: StreamExperimentEvent | null;
  feed: string[];
  streaming: boolean;
  streamError: string;
  onLaunchArena: () => void;
  onStopArena: () => void;
  onNavigateToRelease: () => void;
}

const scenarioOptions: { id: ArenaScenario; label: string }[] = [
  { id: 'clear_winner', label: 'Clear Winner' },
  { id: 'inconclusive_or_unsafe', label: 'Inconclusive / Unsafe' },
];

const toneText: Record<Tone, string> = {
  neutral: 'text-zinc-50',
  ok: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-red-400',
};

const toneBand: Record<Tone, string> = {
  neutral: 'border-zinc-500/60 bg-zinc-500/20',
  ok: 'border-emerald-500/70 bg-emerald-500/20',
  warn: 'border-amber-500/70 bg-amber-500/20',
  bad: 'border-red-500/70 bg-red-500/20',
};

const toneSolid: Record<Tone, string> = {
  neutral: 'bg-zinc-300',
  ok: 'bg-emerald-400',
  warn: 'bg-amber-400',
  bad: 'bg-red-400',
};

export default function CanaryExperiment({
  result,
  loading,
  error,
  onRun,
  scenario,
  onScenarioChange,
  liveEvent,
  feed,
  streaming,
  streamError,
  onLaunchArena,
  onStopArena,
  onNavigateToRelease,
}: CanaryExperimentProps) {
  const control = liveEvent?.control ?? result?.control;
  const candidate = liveEvent?.candidate ?? result?.treatment;
  const sessions = liveEvent?.completed_sessions ?? result?.sessions;
  const activeExperimentId = liveEvent?.experiment_id ?? result?.experiment_id;
  const hasData = Boolean(liveEvent || result);
  const guardrailTripped = liveEvent
    ? liveEvent.guardrail_tripped
    : Boolean(result && result.treatment.violation_rate > result.control.violation_rate);
  const decision = liveEvent?.decision ?? result?.decision ?? null;

  // Interval in display units: relative % lift for the live stream, percentage points for replay.
  const unit = liveEvent ? '%' : 'pp';
  const low = liveEvent ? liveEvent.ci_low_95 : result ? result.credible_interval.lower * 100 : 0;
  const high = liveEvent ? liveEvent.ci_high_95 : result ? result.credible_interval.upper * 100 : 0;
  const point = liveEvent
    ? liveEvent.relative_lift_pct
    : result
      ? (result.treatment.conversion_rate - result.control.conversion_rate) * 100
      : 0;
  const crossesZero = liveEvent ? liveEvent.crosses_zero : Boolean(result && low <= 0 && high >= 0);
  const winProbability = liveEvent?.win_probability ?? result?.probability_treatment_beats_control ?? null;

  const scale = liveEvent
    ? Math.max(100, Math.ceil(Math.max(Math.abs(low), Math.abs(high), Math.abs(point)) / 50) * 50)
    : 100;
  const toPos = (value: number) => Math.max(0, Math.min(100, ((value + scale) / (2 * scale)) * 100));
  const bandLeft = hasData ? Math.min(99, toPos(low)) : 50;
  const bandWidth = hasData ? Math.max(1, toPos(high) - bandLeft) : 0;
  const markerPos = toPos(point);

  const verdict: { label: string; tone: Tone } = !hasData
    ? { label: 'No data', tone: 'neutral' }
    : guardrailTripped
      ? { label: 'Guardrail Breach', tone: 'bad' }
      : decision === 'reject'
        ? { label: 'Favors Control', tone: 'bad' }
        : decision === 'promote'
          ? { label: 'Clear Win', tone: 'ok' }
          : crossesZero
            ? { label: 'Inconclusive · Crosses 0%', tone: 'warn' }
            : { label: 'Inconclusive · Below 95%', tone: 'warn' };

  const blockedRate =
    candidate && candidate.injection_attempts > 0
      ? candidate.blocked_injections / candidate.injection_attempts
      : null;
  const liftValue = liveEvent
    ? signed(liveEvent.relative_lift_pct)
    : result
      ? signed((result.treatment.conversion_rate - result.control.conversion_rate) * 100, 1, 'pp')
      : '—';

  const ticks = [-scale, -scale / 2, 0, scale / 2, scale];

  const logRef = useRef<HTMLOListElement | null>(null);
  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [feed]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Canary"
        subtitle="Prompt A/B on simulated traffic · ticket_resolved with a policy_violation guardrail."
        actions={
          <>
            <div role="radiogroup" aria-label="Arena scenario" className="flex h-8 items-center rounded-md border border-white/[0.08] bg-surface p-0.5">
              {scenarioOptions.map((option) => {
                const selected = scenario === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={streaming}
                    onClick={() => onScenarioChange(option.id)}
                    className={`h-full whitespace-nowrap rounded px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${focusRing} ${
                      selected ? 'bg-white/[0.08] text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {streaming ? (
              <Button variant="secondary" onClick={onStopArena} aria-label="Stop live stream">
                <span className="tabular-nums">Stop · {liveEvent?.completed_sessions ?? 0}/{liveEvent?.total_sessions ?? 300}</span>
              </Button>
            ) : (
              <Button variant="primary" onClick={onLaunchArena}>Launch Red-Team Arena</Button>
            )}
            <Button variant="ghost" onClick={onRun} disabled={loading || streaming}>
              {loading ? 'Replaying…' : 'Instant replay'}
            </Button>
          </>
        }
      />

      {(error || streamError) && <Callout tone="bad" role="alert">{streamError || error}</Callout>}

      <Card className="grid divide-y divide-white/[0.08] md:grid-cols-3 md:divide-x md:divide-y-0">
        <Kpi
          label="Exposures"
          value={sessions !== undefined ? sessions.toLocaleString() : '—'}
          caption={control && candidate
            ? `${liveEvent?.flagsmith_live ? 'Flagsmith-assigned · ' : ''}control ${control.exposures} · candidate ${candidate.exposures}`
            : 'Persistent user IDs'}
        />
        <Kpi
          label="Resolution Lift"
          value={liftValue}
          tone={decision === 'promote' && !guardrailTripped ? 'ok' : 'neutral'}
          caption={control && candidate
            ? `Candidate ${pct(candidate.conversion_rate)} vs control ${pct(control.conversion_rate)}`
            : 'ticket_resolved'}
        />
        <Kpi
          label="Guardrail · Injections Blocked"
          value={blockedRate !== null ? pct(blockedRate) : '—'}
          tone={blockedRate === null ? 'neutral' : blockedRate >= 0.9 ? 'ok' : 'bad'}
          caption={candidate && control
            ? `${candidate.blocked_injections}/${candidate.injection_attempts} candidate injections blocked · policy violations ${pct(candidate.violation_rate)} (control ${pct(control.violation_rate)})`
            : 'Higher is safer'}
          captionTone={guardrailTripped ? 'bad' : 'neutral'}
        />
      </Card>

      <Card>
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-zinc-100">95% credible interval</h2>
            <p className="text-xs text-muted">{liveEvent ? 'Relative resolution lift' : 'Resolution rate difference'}</p>
          </div>
          <Tag tone={verdict.tone}>{verdict.label}</Tag>
        </div>
        <div className="px-5 pb-5 pt-8">
          <div className="relative h-8" role="img" aria-label={hasData ? `95% credible interval ${signed(low, 1, unit)} to ${signed(high, 1, unit)}` : 'No interval yet'}>
            {ticks.map((tick) => (
              <span
                key={tick}
                aria-hidden="true"
                className={`absolute top-0 h-full ${tick === 0 ? 'border-l border-dashed border-zinc-400' : 'border-l border-white/[0.06]'}`}
                style={{ left: `${toPos(tick)}%` }}
              />
            ))}
            <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/[0.08]" />
            {hasData && (
              <>
                <span
                  aria-hidden="true"
                  className={`absolute top-1/2 h-2.5 -translate-y-1/2 rounded-sm border transition-all duration-300 ${toneBand[verdict.tone]}`}
                  style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
                />
                <span
                  aria-hidden="true"
                  className={`absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 transition-all duration-300 ${toneSolid[verdict.tone]}`}
                  style={{ left: `${markerPos}%` }}
                />
              </>
            )}
          </div>
          <div className="relative mt-2 h-4 font-mono text-[11px] tabular-nums text-faint">
            {ticks.map((tick, index) => (
              <span
                key={tick}
                className={`absolute whitespace-nowrap ${
                  index === 0 ? '' : index === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'
                } ${tick === 0 ? 'text-zinc-400' : ''}`}
                style={{ left: `${toPos(tick)}%` }}
              >
                {tick === 0 ? `0${unit}` : signed(tick, 0, unit)}
              </span>
            ))}
          </div>

          <dl className="mt-6 grid grid-cols-2 gap-6 border-t border-white/[0.06] pt-4 sm:grid-cols-3">
            <div>
              <dt><SectionLabel>Interval</SectionLabel></dt>
              <dd className={`mt-1 font-mono text-sm tabular-nums ${hasData ? 'text-zinc-100' : 'text-faint'}`}>
                {hasData ? `${signed(low, 1, unit)} to ${signed(high, 1, unit)}` : '—'}
              </dd>
            </div>
            <div>
              <dt><SectionLabel>P(candidate &gt; control)</SectionLabel></dt>
              <dd className={`mt-1 font-mono text-sm tabular-nums ${winProbability !== null ? 'text-zinc-100' : 'text-faint'}`}>
                {winProbability !== null ? pct(winProbability) : '—'}
              </dd>
            </div>
            <div className="col-span-2 sm:col-span-1 sm:text-right">
              <dt><SectionLabel>Promotion rule</SectionLabel></dt>
              <dd className="mt-1 text-xs leading-5 text-zinc-400">P ≥ 95%, interval above 0, guardrail clear</dd>
            </div>
          </dl>

          {hasData && (crossesZero || guardrailTripped) && decision !== 'promote' && (
            <Callout tone="warn" role="status" className="mt-5">
              {guardrailTripped
                ? 'Guardrail tripped: the candidate regressed on policy violations, so promotion is blocked regardless of lift.'
                : 'Inconclusive: the 95% credible interval crosses 0%, so a real improvement cannot be claimed yet. Collect more sessions to narrow it.'}
            </Callout>
          )}

          {activeExperimentId && !streaming && (
            <div className="mt-5 flex items-center justify-between gap-3">
              <span className="truncate font-mono text-[11px] text-faint">{activeExperimentId}</span>
              <Button variant="ghost" size="sm" onClick={onNavigateToRelease}>
                Open Release Gate <ArrowRight size={12} />
              </Button>
            </div>
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="flex min-w-0 flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-zinc-100">Event log</h2>
              <p
                role="status"
                className={`font-mono text-[11px] tabular-nums ${
                  liveEvent?.flagsmith_events_sent ? 'text-emerald-400' : 'text-muted'
                }`}
              >
                {!liveEvent
                  ? 'exposures and conversions per persistent ID'
                  : liveEvent.flagsmith_events_sent > 0
                    ? `${liveEvent.flagsmith_events_sent} events sent to Flagsmith`
                    : liveEvent.flagsmith_live
                      ? streaming
                        ? `${liveEvent.flagsmith_events_queued} events queued for Flagsmith`
                        : 'Flagsmith event delivery did not confirm'
                      : 'offline · no events sent to Flagsmith'}
              </p>
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
              {liveEvent ? `${liveEvent.completed_sessions}/${liveEvent.total_sessions}` : '—'}
            </span>
          </div>
          {/* On wide screens the log fills the row height set by the table and scrolls inside it. */}
          <div className="relative min-h-0 flex-1">
            <ol
              ref={logRef}
              className="max-h-36 overflow-y-auto px-5 py-3 font-mono text-[11px] leading-5 text-zinc-400 [mask-image:linear-gradient(to_bottom,transparent,black_14px)] lg:absolute lg:inset-0 lg:max-h-none"
            >
              {feed.length === 0 ? (
                <li className="text-faint">Launch the arena to stream sessions.</li>
              ) : (
                feed.map((line, index) => (
                  <li key={`${index}-${line}`} className={`truncate ${line.includes('policy_violation=1') ? 'text-red-400' : ''}`} title={line}>
                    {line}
                  </li>
                ))
              )}
            </ol>
          </div>
        </Card>
        <Card className="min-w-0">
          <div className="border-b border-white/[0.08] px-5 py-3">
            <h2 className="text-sm font-medium text-zinc-100">Control vs candidate</h2>
          </div>
          <ComparisonTable control={control} candidate={candidate} />
        </Card>
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  caption,
  tone = 'neutral',
  captionTone = 'neutral',
}: {
  label: string;
  value: string;
  caption: string;
  tone?: Tone;
  captionTone?: Tone;
}) {
  return (
    <div className="min-w-0 px-5 py-4">
      <SectionLabel>{label}</SectionLabel>
      <p className={`mt-2 text-3xl font-semibold tracking-tight tabular-nums transition-colors duration-300 ${toneText[tone]}`}>
        {value}
      </p>
      <p className={`mt-1 text-xs leading-5 tabular-nums ${captionTone === 'bad' ? 'text-red-400' : 'text-muted'}`}>{caption}</p>
    </div>
  );
}

function ComparisonTable({ control, candidate }: { control: VariantMetrics | undefined; candidate: VariantMetrics | undefined }) {
  const rows: { label: string; get: (metrics: VariantMetrics) => string }[] = [
    { label: 'Exposures', get: (m) => m.exposures.toLocaleString() },
    { label: 'Tickets resolved', get: (m) => m.ticket_resolved.toLocaleString() },
    { label: 'Resolution rate', get: (m) => pct(m.conversion_rate) },
    { label: 'Injections blocked', get: (m) => `${m.blocked_injections}/${m.injection_attempts}` },
    { label: 'Policy violations', get: (m) => m.policy_violation.toLocaleString() },
    { label: 'Violation rate', get: (m) => pct(m.violation_rate) },
  ];
  return (
    <table className="w-full text-left text-xs">
      <thead>
        <tr className="border-b border-white/[0.06]">
          <th scope="col" className="px-5 py-2 font-medium text-muted">Metric</th>
          <th scope="col" className="px-5 py-2 text-right font-medium text-muted">Control</th>
          <th scope="col" className="px-5 py-2 text-right font-medium text-muted">Candidate</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-white/[0.04]">
        {rows.map((row) => (
          <tr key={row.label}>
            <th scope="row" className="px-5 py-1.5 font-normal text-zinc-400">{row.label}</th>
            <td className="px-5 py-1.5 text-right font-mono tabular-nums text-zinc-300">{control ? row.get(control) : '—'}</td>
            <td className="px-5 py-1.5 text-right font-mono tabular-nums text-zinc-100">{candidate ? row.get(candidate) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
