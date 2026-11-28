import { Activity, FlaskConical, Gauge, Radio, RefreshCw, Shield } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  parseStreamEvent,
  streamExperimentUrl,
  type ChaosComparisonResponse,
  type ChatResponse,
  type ExperimentResponse,
  type Flags,
  type HealthResponse,
  type ReleaseResponse,
  type Scenario,
  type SkillXrayResponse,
  type StreamExperimentEvent,
} from './api/client';
import CanaryExperiment from './components/CanaryExperiment';
import LiveSandbox from './components/LiveSandbox';
import ReleaseGate from './components/ReleaseGate';
import TopFuseBar from './components/TopFuseBar';
import { Badge, Button } from './components/ui';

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
  const [chaosComparison, setChaosComparison] = useState<ChaosComparisonResponse | null>(null);
  const [chaosLoading, setChaosLoading] = useState(false);
  const [chaosError, setChaosError] = useState('');
  const [scenario, setScenario] = useState<'clear_winner' | 'inconclusive_or_unsafe'>('clear_winner');
  const [liveEvent, setLiveEvent] = useState<StreamExperimentEvent | null>(null);
  const [feed, setFeed] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState('');
  const streamSourceRef = useRef<EventSource | null>(null);
  const [release, setRelease] = useState<ReleaseResponse | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [releaseError, setReleaseError] = useState('');
  const [xray, setXray] = useState<SkillXrayResponse | null>(null);
  const [xrayLoading, setXrayLoading] = useState(false);
  const [xrayError, setXrayError] = useState('');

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

  const refreshXray = useCallback(async () => {
    setXrayLoading(true);
    setXrayError('');
    try {
      const result = await api.skillXray();
      setXray(result);
    } catch (requestError) {
      setXrayError(requestError instanceof Error ? requestError.message : 'Skill x-ray failed.');
    } finally {
      setXrayLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
    void refreshXray();
  }, [refreshHealth, refreshXray]);

  useEffect(() => {
    if (health !== null) return undefined;
    const timer = window.setInterval(() => {
      void refreshHealth();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [health, refreshHealth]);

  useEffect(() => () => {
    streamSourceRef.current?.close();
  }, []);

  const onChat = async (
    message: string,
    chatScenario: Scenario,
    sessionId: string,
  ): Promise<ChatResponse> => {
    const response = await api.chat({
      message,
      scenario: chatScenario,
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
      setHealth((current) => (current ? {
        ...current,
        flags: {
          ...current.flags,
          kill_switch: result.active,
        },
        mode: result.mode,
      } : current));
      await refreshHealth();
    } catch (error) {
      setApiError(error instanceof Error ? error.message : 'Kill switch request failed.');
    } finally {
      setBusy(false);
    }
  };

  const stopArena = useCallback(() => {
    streamSourceRef.current?.close();
    streamSourceRef.current = null;
    setStreaming(false);
  }, []);

  const launchArena = useCallback(() => {
    stopArena();
    setExperiment(null);
    setExperimentError('');
    setRelease(null);
    setReleaseError('');
    setLiveEvent(null);
    setFeed([]);
    setStreamError('');
    setStreaming(true);
    const source = new EventSource(streamExperimentUrl(scenario, 300));
    streamSourceRef.current = source;
    source.onmessage = (event) => {
      try {
        const payload: unknown = JSON.parse(event.data);
        const next = parseStreamEvent(payload);
        setLiveEvent(next);
        setFeed((current) => [...current, next.event_log_line].slice(-5));
        if (next.completed_sessions >= next.total_sessions) {
          source.close();
          if (streamSourceRef.current === source) streamSourceRef.current = null;
          setStreaming(false);
        }
      } catch (streamParseError) {
        source.close();
        if (streamSourceRef.current === source) streamSourceRef.current = null;
        setStreaming(false);
        setStreamError(
          streamParseError instanceof Error ? streamParseError.message : 'Invalid stream event.',
        );
      }
    };
    source.onerror = () => {
      source.close();
      if (streamSourceRef.current === source) streamSourceRef.current = null;
      setStreaming(false);
      setStreamError('Live stream connection failed or was interrupted.');
    };
  }, [scenario, stopArena]);

  const onRunExperiment = async () => {
    stopArena();
    setLiveEvent(null);
    setFeed([]);
    setStreamError('');
    setExperimentLoading(true);
    setExperimentError('');
    try {
      const result = await api.runExperiment(300);
      setExperiment(result);
      setRelease(null);
      setReleaseError('');
    } catch (error) {
      setExperimentError(error instanceof Error ? error.message : 'Experiment replay failed.');
    } finally {
      setExperimentLoading(false);
    }
  };

  const onRunChaosComparison = async (): Promise<ChaosComparisonResponse | null> => {
    setChaosLoading(true);
    setChaosError('');
    try {
      const result = await api.compareChaos();
      setChaosComparison(result);
      setApiError('');
      setHealth({
        status: 'ok',
        mode: result.protected.mode,
        flags: result.protected.flags,
      });
      return result;
    } catch (error) {
      setChaosError(error instanceof Error ? error.message : 'Attack comparison failed.');
      return null;
    } finally {
      setChaosLoading(false);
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
  const activeExperimentId = liveEvent?.experiment_id ?? experiment?.experiment_id ?? null;
  const activeDecision = liveEvent?.decision ?? experiment?.decision ?? null;
  const activeGuardrailTripped =
    liveEvent?.guardrail_tripped ??
    (experiment ? experiment.treatment.violation_rate > experiment.control.violation_rate : false);

  return (
    <div className="min-h-screen bg-canvas text-slate-100">
      <TopFuseBar
        flags={flags}
        mode={mode}
        killSwitchActive={flags.kill_switch === true}
        underAttack={chaosLoading}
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
            <span className={`h-1.5 w-1.5 rounded-full ${mode === 'live' ? 'bg-mint shadow-glow' : mode === 'unavailable' ? 'bg-danger' : 'bg-amber'}`} />
            {mode === 'live' ? 'Runtime connected' : mode === 'unavailable' ? 'Backend offline · fail-closed' : 'Fail-closed · offline replay'}
          </div>
        </div>

        {apiError && (
          <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber/20 bg-amber/[0.05] px-4 py-3 text-xs text-amber">
            <span className="flex items-center gap-2">
              <Radio size={14} />
              Backend unavailable — UI remains in a fail-closed state. {apiError}
            </span>
            <Button type="button" variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => void refreshHealth()}>
              <RefreshCw size={12} />
              Retry
            </Button>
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
            disabled={flags.kill_switch === true}
            comparison={chaosComparison}
            comparisonLoading={chaosLoading}
            comparisonError={chaosError}
            onRunComparison={onRunChaosComparison}
          />
        )}
        {view === 'canary' && (
          <CanaryExperiment
            result={experiment}
            loading={experimentLoading}
            error={experimentError}
            onRun={() => void onRunExperiment()}
            scenario={scenario}
            onScenarioChange={setScenario}
            liveEvent={liveEvent}
            feed={feed}
            streaming={streaming}
            streamError={streamError}
            onLaunchArena={launchArena}
            onStopArena={stopArena}
            onNavigateToRelease={() => setView('release')}
          />
        )}
        {view === 'release' && (
          <ReleaseGate
            experimentId={activeExperimentId}
            experimentDecision={activeDecision}
            guardrailTripped={activeGuardrailTripped}
            release={release}
            loading={releaseLoading}
            error={releaseError}
            xray={xray}
            xrayLoading={xrayLoading}
            xrayError={xrayError}
            onRefreshXray={() => void refreshXray()}
            onRequest={onRequestRelease}
            onDecision={onReleaseDecision}
            onReset={() => {
              setRelease(null);
              setReleaseError('');
            }}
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
