import { Activity, FlaskConical, Gauge, Radio, Shield } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, type ChatResponse, type ExperimentResponse, type Flags, type HealthResponse, type ReleaseResponse, type Scenario } from './api/client';
import CanaryExperiment from './components/CanaryExperiment';
import LiveSandbox from './components/LiveSandbox';
import ReleaseGate from './components/ReleaseGate';
import TopFuseBar from './components/TopFuseBar';
import { Badge } from './components/ui';

type View = 'sandbox' | 'canary' | 'release';

const views: { id: View; label: string; icon: typeof Shield }[] = [
  { id: 'sandbox', label: 'Live Sandbox', icon: Shield },
  { id: 'canary', label: 'Canary Experiment', icon: FlaskConical },
  { id: 'release', label: 'Release Gate', icon: Gauge },
];

const closedFlags: Flags = {
  support_agent_enabled: false,
  tool_issue_refund: false,
  pii_strict: false,
  prompt_variants_enabled: false,
  kill_switch: false,
};

export default function App() {
  const [view, setView] = useState<View>('sandbox');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [apiError, setApiError] = useState('');
  const [busy, setBusy] = useState(false);
  const [experiment, setExperiment] = useState<ExperimentResponse | null>(null);
  const [experimentLoading, setExperimentLoading] = useState(false);
  const [experimentError, setExperimentError] = useState('');
  const [release, setRelease] = useState<ReleaseResponse | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [releaseError, setReleaseError] = useState('');

  const refreshHealth = useCallback(async () => {
    try {
      const current = await api.health();
      setHealth(current);
      setApiError('');
    } catch (error) {
      setHealth(null);
      setApiError(error instanceof Error ? error.message : 'Backend health check failed.');
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const onChat = async (
    message: string,
    scenario: Scenario,
    sessionId: string,
  ): Promise<ChatResponse> => {
    const response = await api.chat({
      message,
      scenario,
      session_id: sessionId,
    });
    setHealth((current) => current ? { ...current, flags: response.flags, mode: response.mode } : current);
    if (response.kill_switch_active) setView('sandbox');
    return response;
  };

  const onKillSwitch = async () => {
    if (!health || busy) return;
    setBusy(true);
    setApiError('');
    try {
      const result = await api.setKillSwitch(health.flags.kill_switch !== true);
      setHealth({ ...health, flags: { ...health.flags, kill_switch: result.active }, mode: result.mode });
      if (!result.message.includes('refresh failed')) await refreshHealth();
      else setApiError(result.message);
    } catch (error) {
      setApiError(error instanceof Error ? error.message : 'Kill switch request failed.');
    } finally {
      setBusy(false);
    }
  };

  const onRunExperiment = async () => {
    setExperimentLoading(true);
    setExperimentError('');
    try {
      const result = await api.runExperiment(300);
      setExperiment(result);
      setRelease(null);
    } catch (error) {
      setExperimentError(error instanceof Error ? error.message : 'Experiment replay failed.');
    } finally {
      setExperimentLoading(false);
    }
  };

  const onRequestRelease = async (experimentId: string) => {
    setReleaseLoading(true);
    setReleaseError('');
    try {
      const result = await api.requestRelease(experimentId);
      setRelease(result);
      return result;
    } catch (error) {
      setReleaseError(error instanceof Error ? error.message : 'Release approval request failed.');
      throw error;
    } finally {
      setReleaseLoading(false);
    }
  };

  const onReleaseDecision = async (threadId: string, approved: boolean) => {
    setReleaseLoading(true);
    setReleaseError('');
    try {
      const result = await api.decideRelease(threadId, approved);
      setRelease(result);
      return result;
    } catch (error) {
      setReleaseError(error instanceof Error ? error.message : 'Release decision failed.');
      throw error;
    } finally {
      setReleaseLoading(false);
    }
  };

  const flags = health?.flags ?? closedFlags;
  const mode = health?.mode ?? 'unavailable';
  const selectedView = views.find((item) => item.id === view);

  return (
    <div className="min-h-screen bg-canvas text-slate-100">
      <TopFuseBar
        flags={flags}
        mode={mode}
        killSwitchActive={flags.kill_switch === true}
        onToggleKillSwitch={() => void onKillSwitch()}
        busy={busy}
      />
      <main className="mx-auto max-w-[1440px] px-4 pb-12 pt-6 md:px-8 md:pt-8">
        <div className="mb-6 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="mint"><Activity size={11} />agent control plane</Badge>
              <Badge tone="neutral">open source · offline-ready</Badge>
            </div>
            <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white md:text-[30px]">
              Safety switchboard<span className="text-mint">.</span>
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
              Gate tools, redact sensitive data, measure policy variants, and require a human at the release boundary.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className={`h-1.5 w-1.5 rounded-full ${mode === 'live' ? 'bg-mint shadow-glow' : 'bg-amber'}`} />
            {mode === 'live' ? 'Runtime connected' : 'Fail-closed · offline replay'}
          </div>
        </div>

        {apiError && (
          <div role="status" className="mb-5 flex items-center gap-2 rounded-lg border border-amber/20 bg-amber/[0.05] px-4 py-3 text-xs text-amber">
            <Radio size={14} />
            Backend unavailable — UI remains in a fail-closed state. {apiError}
          </div>
        )}

        <nav className="mb-5 flex flex-wrap gap-1 rounded-xl border border-line bg-panel p-1.5" aria-label="FuseRail views">
          {views.map((item, index) => {
            const Icon = item.icon;
            const selected = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2.5 text-xs font-medium transition-colors md:px-4 ${
                  selected ? 'bg-white/[0.08] text-white shadow-sm' : 'text-muted hover:bg-white/[0.04] hover:text-slate-200'
                }`}
                aria-current={selected ? 'page' : undefined}
              >
                <Icon size={14} />
                <span>{item.label}</span>
                <span className="hidden font-mono text-[9px] text-muted sm:inline">0{index + 1}</span>
              </button>
            );
          })}
          <span className="ml-auto hidden items-center gap-1.5 px-3 text-[10px] uppercase tracking-[0.14em] text-muted md:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-mint" />{selectedView?.label}
          </span>
        </nav>

        {view === 'sandbox' && (
          <LiveSandbox
            onChat={onChat}
            onResult={(result) => setHealth((current) => current ? { ...current, flags: result.flags, mode: result.mode } : current)}
            disabled={flags.kill_switch === true}
          />
        )}
        {view === 'canary' && (
          <CanaryExperiment
            result={experiment}
            loading={experimentLoading}
            error={experimentError}
            onRun={() => void onRunExperiment()}
          />
        )}
        {view === 'release' && (
          <ReleaseGate
            experimentId={experiment?.experiment_id ?? null}
            release={release}
            loading={releaseLoading}
            error={releaseError}
            onRequest={onRequestRelease}
            onDecision={onReleaseDecision}
          />
        )}
        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[10px] text-muted">
          <span>FuseRail · runtime safety for AI agents</span>
          <span className="font-mono">DefaultFlag(False) · 2s refresh · HITL required</span>
        </footer>
      </main>
    </div>
  );
}
