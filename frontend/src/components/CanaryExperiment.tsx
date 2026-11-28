import { Activity, ArrowRight, Play, ShieldCheck, TrendingUp } from 'lucide-react';
import type { ExperimentResponse } from '../api/client';
import { Badge, Button, Card } from './ui';

interface CanaryExperimentProps {
  result: ExperimentResponse | null;
  loading: boolean;
  error: string;
  onRun: () => void;
}

function percentage(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export default function CanaryExperiment({ result, loading, error, onRun }: CanaryExperimentProps) {
  const interval = result?.credible_interval;
  const left = interval ? Math.max(0, Math.min(100, ((interval.lower + 1) / 2) * 100)) : 50;
  const right = interval ? Math.max(left, Math.min(100, ((interval.upper + 1) / 2) * 100)) : 50;
  const intervalWidth = right - left;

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
              <Badge tone={result ? 'mint' : 'neutral'}>persistent IDs</Badge>
            </div>
            <p className="mt-1 max-w-xl text-xs leading-5 text-muted">
              Run a reproducible offline replay and compare ticket resolution against policy-violation guardrails.
            </p>
          </div>
        </div>
        <Button type="button" variant="primary" onClick={onRun} disabled={loading}>
          <Play size={14} />
          {loading ? 'Running replay…' : 'Run 300-session replay'}
        </Button>
      </Card>

      {error && <p role="alert" className="rounded-lg border border-danger/20 bg-danger/5 px-4 py-3 text-xs text-danger">{error}</p>}

      <div className="grid gap-4 md:grid-cols-3">
        <MetricCard
          label="Persistent exposures"
          value={result ? result.sessions.toLocaleString() : '—'}
          caption={result ? `Control ${result.control.exposures} · treatment ${result.treatment.exposures}` : 'Stable session assignment'}
          icon={<Activity size={15} />}
        />
        <MetricCard
          label="Primary · ticket resolved"
          value={result ? percentage(result.treatment.conversion_rate) : '—'}
          caption={result ? `Control ${percentage(result.control.conversion_rate)} · treatment ${result.treatment.ticket_resolved} resolved` : 'Conversion by variant'}
          icon={<TrendingUp size={15} />}
        />
        <MetricCard
          label="Guardrail · policy violation"
          value={result ? percentage(result.treatment.violation_rate) : '—'}
          caption={result ? `${result.treatment.blocked_injections}/${result.treatment.injection_attempts} treatment injections blocked` : 'Lower is safer'}
          icon={<ShieldCheck size={15} />}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.8fr)]">
        <Card className="p-5 md:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Bayesian treatment lift</h3>
              <p className="mt-1 text-xs text-muted">95% posterior credible interval for the conversion-rate difference.</p>
            </div>
            {result && <Badge tone={result.decision === 'promote' ? 'mint' : result.decision === 'reject' ? 'danger' : 'amber'}>{result.decision}</Badge>}
          </div>
          <div className="mt-8">
            <div className="relative h-3 rounded-full bg-white/[0.05]">
              <span className="absolute left-1/2 top-[-7px] h-6 w-px bg-slate-400/70" />
              {result && (
                <span
                  className="absolute top-0 h-3 rounded-full bg-mint shadow-glow"
                  style={{ left: `${left}%`, width: `${intervalWidth}%` }}
                />
              )}
              {result && (
                <span className="absolute top-[-3px] h-5 w-1.5 rounded-full bg-white" style={{ left: `${left + intervalWidth / 2}%` }} />
              )}
            </div>
            <div className="mt-3 flex justify-between font-mono text-[10px] text-muted">
              <span>-100% lift</span>
              <span>0%</span>
              <span>+100% lift</span>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 rounded-lg border border-line bg-white/[0.02] p-3">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-muted">95% interval</p>
                <p className="mt-1 font-mono text-xs text-slate-200">
                  {interval ? `${percentage(interval.lower)} to ${percentage(interval.upper)}` : 'Run replay to calculate'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider text-muted">P(treatment &gt; control)</p>
                <p className="mt-1 font-mono text-xs text-mint">
                  {result ? percentage(result.probability_treatment_beats_control) : '—'}
                </p>
              </div>
            </div>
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
          {result && (
            <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
              <span className="truncate font-mono text-[10px] text-muted">{result.experiment_id}</span>
              <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-mint">HITL next <ArrowRight size={12} /></span>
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
}: {
  label: string;
  value: string;
  caption: string;
  icon: React.ReactNode;
}) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between text-muted">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em]">{label}</span>
        {icon}
      </div>
      <p className="mt-4 font-mono text-3xl tracking-tight text-white">{value}</p>
      <p className="mt-2 text-xs text-muted">{caption}</p>
    </Card>
  );
}
