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
import TopFuseBar, { type FuseNotice, type View } from './components/TopFuseBar';
import { Button, Callout } from './components/ui';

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

  const [notice, setNotice] = useState<FuseNotice | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const showNotice = useCallback((next: FuseNotice) => {
    setNotice(next);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);
  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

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
    const enabling = health.flags.kill_switch !== true;
    const started = performance.now();
    try {
      const result = await api.setKillSwitch(enabling);
      const elapsed = Math.round(performance.now() - started);
      showNotice(
        result.remote_error
          ? { text: `kill_switch ${enabling ? 'tripped' : 'reset'} locally · flagsmith write failed`, tone: 'warn' }
          : result.remote_updated
          ? {
              text: `tool_issue_refund ${enabling ? 'disabled' : 're-enabled'} in flagsmith · ${elapsed}ms`,
              tone: enabling ? 'bad' : 'ok',
            }
          : result.remote_refreshed
            ? {
                text: `kill_switch ${enabling ? 'tripped' : 'reset'} · flagsmith refreshed in ${elapsed}ms`,
                tone: enabling ? 'bad' : 'ok',
              }
            : { text: `kill_switch ${enabling ? 'tripped' : 'reset'} locally · flagsmith unreachable`, tone: 'warn' },
      );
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
        setFeed((current) => [...current, next.event_log_line].slice(-40));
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
      if (result.protected.flags.kill_switch) {
        showNotice({
          text: result.protected.remote_updated
            ? 'tool_issue_refund disabled in flagsmith · environment refreshed'
            : result.protected.environment_refreshed
              ? 'tool_issue_refund tripped · flagsmith environment refreshed'
              : 'tool_issue_refund tripped locally',
          tone: 'bad',
        });
      }
      setHealth((current) => ({
        ...current,
        status: 'ok',
        mode: result.protected.mode,
        flags: result.protected.flags,
      }));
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

  const onResetRelease = async () => {
    const promoted = release?.remote_promoted === true;
    const threadId = release?.thread_id ?? null;
    setRelease(null);
    setReleaseError('');
    if (!promoted) return;
    // A live promotion moved prompt_variant to 100%; restore the canary split.
    try {
      const result = await api.resetRelease(threadId);
      showNotice(
        result.remote_reset
          ? { text: 'prompt_variant restored to 50/50 in flagsmith', tone: 'ok' }
          : { text: result.message, tone: 'warn' },
      );
    } catch (error) {
      setReleaseError(error instanceof Error ? error.message : 'Restoring the canary split failed.');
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
  const activeExperimentId = liveEvent?.experiment_id ?? experiment?.experiment_id ?? null;
  const activeDecision = liveEvent?.decision ?? experiment?.decision ?? null;
  const activeGuardrailTripped =
    liveEvent?.guardrail_tripped ??
    (experiment ? experiment.treatment.violation_rate > experiment.control.violation_rate : false);
  const activeInterval = liveEvent
    ? { low: liveEvent.ci_low_95, high: liveEvent.ci_high_95, unit: 'relative' as const }
    : experiment
      ? {
          low: experiment.credible_interval.lower * 100,
          high: experiment.credible_interval.upper * 100,
          unit: 'pp' as const,
        }
      : null;
  const activeWinProbability =
    liveEvent?.win_probability ?? experiment?.probability_treatment_beats_control ?? null;

  return (
    <div className="min-h-screen bg-canvas text-zinc-300">
      <TopFuseBar
        flags={flags}
        mode={mode}
        killSwitchActive={flags.kill_switch === true}
        underAttack={chaosLoading}
        onToggleKillSwitch={() => void onKillSwitch()}
        busy={busy}
        view={view}
        onViewChange={setView}
        notice={notice}
      />
      <main className="mx-auto max-w-[1280px] space-y-6 px-6 py-6">
        {apiError && (
          <Callout tone="bad" role="status" className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0">Backend unreachable. UI stays fail-closed. <span className="text-red-300/70">{apiError}</span></span>
            <Button size="sm" variant="secondary" onClick={() => void refreshHealth()}>
              Retry
            </Button>
          </Callout>
        )}

        {view === 'sandbox' && (
          <LiveSandbox
            onChat={onChat}
            disabled={flags.kill_switch === true}
            agentEnabled={flags.support_agent_enabled === true}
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
            interval={activeInterval}
            winProbability={activeWinProbability}
            remoteWrites={health?.remote_writes_available === true}
            release={release}
            loading={releaseLoading}
            error={releaseError}
            xray={xray}
            xrayLoading={xrayLoading}
            xrayError={xrayError}
            onRefreshXray={() => void refreshXray()}
            onRequest={onRequestRelease}
            onDecision={onReleaseDecision}
            onReset={() => void onResetRelease()}
          />
        )}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4 text-xs text-faint">
          <span>FuseRail · open-source runtime safety for AI agents</span>
          <span className="font-mono text-[11px]">MIT</span>
        </footer>
      </main>
    </div>
  );
}