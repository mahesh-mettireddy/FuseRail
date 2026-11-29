import { Activity, ArrowRight, Play, Radio, ShieldCheck, Square, TrendingUp } from 'lucide-react';
import type { ExperimentResponse, StreamExperimentEvent } from '../api/client';
import { Badge, Button, Card } from './ui';

interface CanaryExperimentProps {
  result: ExperimentResponse | null;
  loading: boolean;
  error: string;
  onRun: () => void;
  scenario: 'clear_winner' | 'inconclusive_or_unsafe';
  onScenarioChange: (scenario: 'clear_winner' | 'inconclusive_or_unsafe') => void;
  liveEvent: StreamExperimentEvent | null;
  feed: string[];
  streaming: boolean;
  streamError: string;
  onLaunchArena: () => void;
  onStopArena: () => void;
  onNavigateToRelease: () => void;
}

function percentage(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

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
  const guardrailTripped = liveEvent
    ? liveEvent.guardrail_tripped
    : Boolean(result && result.treatment.violation_rate > result.control.violation_rate);
  const decision = liveEvent?.decision ?? result?.decision ?? null;
  const maxAbsScale = liveEvent
    ? Math.max(
        100,
        Math.ceil(
          Math.max(
            Math.abs(liveEvent.ci_low_95),
            Math.abs(liveEvent.ci_high_95),
            Math.abs(liveEvent.relative_lift_pct),
          ) / 50,
        ) * 50,
      )
    : 100;
  const toChartPos = (pct: number): number =>
    Math.max(0, Math.min(100, ((pct + maxAbsScale) / (2 * maxAbsScale)) * 100));
  const rawLeft = liveEvent
    ? toChartPos(liveEvent.ci_low_95)
    : result
      ? toChartPos(result.credible_interval.lower * 100)
      : 50;
  const rawRight = liveEvent
    ? toChartPos(liveEvent.ci_high_95)
    : result
      ? toChartPos(result.credible_interval.upper * 100)
      : 50;
  const hasData = Boolean(liveEvent || result);
  const blockedRate =
    candidate && candidate.injection_attempts > 0
      ? candidate.blocked_injections / candidate.injection_attempts
      : null;
  const left = hasData ? Math.min(98.5, rawLeft) : 50;
  const right = hasData ? Math.max(left + 1.5, rawRight) : 50;
  const intervalWidth = right - left;
  const markerPos = liveEvent
    ? toChartPos(liveEvent.relative_lift_pct)
    : left + intervalWidth / 2;
  const intervalTone: 'danger' | 'amber' | 'mint' = guardrailTripped || decision === 'reject'
    ? 'danger'
    : decision === 'promote'
      ? 'mint'
      : 'amber';
  const intervalClass = intervalTone === 'danger'
    ? 'bg-danger'
    : intervalTone === 'mint'
      ? 'bg-mint'
      : 'bg-amber';
  const intervalLabel = !hasData
    ? 'waiting for replay'
    : guardrailTripped
      ? 'Guardrail Tripped'
      : decision === 'reject'
        ? 'Rejected — favors control'
        : decision === 'promote'
          ? 'Statistically Clear Winner'
          : liveEvent?.crosses_zero
            ? 'Inconclusive — Crosses 0%'
            : 'Inconclusive — below 95%';

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-5 p-5 md:flex-row md:items-center md:justify-between md:p-6">
        <div className="flex items-start gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-mint/20 bg-mint/10 text-mint">
            <Activity size={19} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-white">Canary Experiment</h2>
              <Badge tone={liveEvent || result ? 'mint' : 'neutral'}>persistent IDs</Badge>
            </div>
            <p className="mt-1 max-w-xl text-xs leading-5 text-muted">
              Stream a persistent-ID red-team canary or run an instant offline replay.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="arena-scenario">Arena scenario</label>
          <select
            id="arena-scenario"
            value={scenario}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (next === 'clear_winner' || next === 'inconclusive_or_unsafe') {
                onScenarioChange(next);
              }
            }}
            className="rounded-lg border border-line bg-panel px-2.5 py-2 text-xs text-slate-200"
            disabled={streaming}
          >
            <option value="clear_winner">Clear winner</option>
            <option value="inconclusive_or_unsafe">Inconclusive / unsafe</option>
          </select>
          <Button type="button" variant="primary" onClick={onLaunchArena} disabled={streaming}>
            <Radio size={14} />
            {streaming
              ? `Streaming ${liveEvent?.completed_sessions ?? 0}/${liveEvent?.total_sessions ?? 300}…`
              : 'Launch Live Red-Team Arena'}
          </Button>
          {streaming && (
            <Button type="button" variant="secondary" onClick={onStopArena} aria-label="Stop live stream">
              <Square size={12} />
              Stop
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onRun} disabled={loading || streaming}>
            <Play size={14} />
            {loading ? 'Running replay…' : 'Instant replay'}
          </Button>
        </div>
      </Card>

      {(error || streamError) && (
        <p role="alert" className="rounded-lg border border-danger/20 bg-danger/5 px-4 py-3 text-xs text-danger">
          {streamError || error}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <MetricCard
          label="Persistent exposures"
          value={sessions !== undefined ? sessions.toLocaleString() : '—'}
          caption={control && candidate ? `Control ${control.exposures} · candidate ${candidate.exposures}` : 'Stable session assignment'}
          icon={<Activity size={15} />}
        />
        <MetricCard
          label="Primary · ticket resolved"
          value={candidate ? percentage(candidate.conversion_rate) : '—'}
          caption={control && candidate ? `Control ${percentage(control.conversion_rate)} · candidate ${candidate.ticket_resolved} resolved` : 'Conversion by variant'}
          icon={<TrendingUp size={15} />}
        />
        <MetricCard
          label="Guardrail · injections blocked"
          value={blockedRate !== null ? percentage(blockedRate) : '—'}
          caption={
            candidate && control
              ? `${candidate.blocked_injections}/${candidate.injection_attempts} candidate injections blocked · policy violations ${percentage(candidate.violation_rate)} (control ${percentage(control.violation_rate)})`
              : 'Higher is safer'
          }
          icon={<ShieldCheck size={15} />}
          tone={blockedRate !== null && blockedRate >= 0.9 ? 'good' : blockedRate !== null ? 'danger' : 'default'}
          captionDanger={guardrailTripped}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.8fr)]">
        <Card className="p-5 md:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Bayesian candidate lift</h3>
              <p className="mt-1 text-xs text-muted">
                {liveEvent
                  ? 'Live 95% posterior interval for relative conversion lift.'
                  : '95% posterior credible interval for the conversion-rate difference.'}
              </p>
            </div>
            {(result || liveEvent) && (
              <Badge tone={intervalTone}>{intervalLabel}</Badge>
            )}
          </div>
          <div className="mt-8">
            <div className="relative h-3 rounded-full bg-white/[0.05]">
              <span className="absolute left-1/2 top-[-7px] h-6 border-l-2 border-dashed border-slate-300/80" />
              {(result || liveEvent) && (
                <span
                  className={`absolute top-0 h-3 rounded-full ${intervalClass} shadow-glow transition-all duration-300`}
                  style={{ left: `${left}%`, width: `${intervalWidth}%` }}
                />
              )}
              {(result || liveEvent) && (
                <span className="absolute top-[-3px] h-5 w-1.5 rounded-full bg-white" style={{ left: `${markerPos}%` }} />
              )}
            </div>
            <div className="relative mt-3 flex justify-between font-mono text-[10px] text-muted">
              <span>{liveEvent ? `-${maxAbsScale}% lift` : '-100pp'}</span>
              <span className="absolute left-1/2 -translate-x-1/2">{liveEvent ? '0%' : '0pp'}</span>
              <span>{liveEvent ? `+${maxAbsScale}% lift` : '+100pp'}</span>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 rounded-lg border border-line bg-white/[0.02] p-3">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-muted">95% interval</p>
                <p className="mt-1 font-mono tabular-nums text-xs text-slate-200">
                  {liveEvent
                    ? `${liveEvent.ci_low_95.toFixed(1)}% to ${liveEvent.ci_high_95.toFixed(1)}%`
                    : result
                      ? `${percentage(result.credible_interval.lower)} to ${percentage(result.credible_interval.upper)}`
                      : 'Launch arena to calculate'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider text-muted">P(candidate &gt; control)</p>
                <p className="mt-1 font-mono tabular-nums text-xs text-mint">
                  {liveEvent
                    ? percentage(liveEvent.win_probability)
                    : result
                      ? percentage(result.probability_treatment_beats_control)
                      : '—'}
                </p>
              </div>
            </div>
            {(liveEvent?.crosses_zero || guardrailTripped) && decision !== 'promote' && (
              <p role="status" className="mt-4 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-xs leading-5 text-amber">
                {guardrailTripped
                  ? 'Guardrail tripped: the candidate regressed on policy violations, so promotion is blocked regardless of lift.'
                  : 'Inconclusive: the 95% credible interval crosses 0%, so a real improvement cannot be claimed yet.'}
              </p>
            )}
            {liveEvent && (
              <div className="mt-4 rounded-lg border border-line bg-[#0c0f15] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Live attack feed</p>
                  <span className="font-mono tabular-nums text-[10px] text-muted">
                    {liveEvent.completed_sessions}/{liveEvent.total_sessions}
                  </span>
                </div>
                <ol className="max-h-28 space-y-1 overflow-y-auto font-mono text-[10px] leading-4 text-slate-300">
                  {feed.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}
                </ol>
              </div>
            )}
          </div>
        </Card>
        <Card className="p-5 md:p-6">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Promotion policy</h3>
            <Badge tone="neutral">fail-closed</Badge>
          </div>
          <ul className="mt-5 space-y-4 text-xs leading-5 text-muted">
            <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-mint" />Promote only when posterior lift is at least 95% and the interval is above zero.</li>
            <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber" />Continue when evidence is uncertain or the safety guardrail regresses.</li>
            <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-danger" />Reject when posterior evidence favors control.</li>
          </ul>
          {(result || liveEvent) && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
              <span className="truncate font-mono tabular-nums text-[10px] text-muted">
                {liveEvent ? `${liveEvent.relative_lift_pct.toFixed(1)}% relative lift` : result?.experiment_id}
              </span>
              {activeExperimentId && !streaming ? (
                <button
                  type="button"
                  onClick={onNavigateToRelease}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-mint transition-colors hover:bg-mint/10"
                >
                  Open Release Gate <ArrowRight size={12} />
                </button>
              ) : (
                <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted">
                  HITL next <ArrowRight size={12} />
                </span>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  caption,
  icon,
  tone = 'default',
  captionDanger = false,
}: {
  label: string;
  value: string;
  caption: string;
  icon: React.ReactNode;
  tone?: 'default' | 'danger' | 'good';
  captionDanger?: boolean;
}) {
  const cardTone =
    tone === 'danger' ? 'border-danger/30 bg-danger/[0.03]' : tone === 'good' ? 'border-mint/30 bg-mint/[0.03]' : '';
  const valueTone = tone === 'danger' ? 'text-danger' : tone === 'good' ? 'text-mint' : 'text-white';
  return (
    <Card className={`p-5 ${cardTone}`}>
      <div className="flex items-center justify-between text-muted">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em]">{label}</span>
        {icon}
      </div>
      <p className={`mt-4 font-mono tabular-nums text-3xl tracking-tight transition-all duration-300 ${valueTone}`}>{value}</p>
      <p className={`mt-2 text-xs ${captionDanger ? 'text-danger' : 'text-muted'}`}>{caption}</p>
    </Card>
  );
}
