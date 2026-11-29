import type { Flags, Mode } from '../api/client';
import { Button, Dot, type Tone } from './ui';

export type View = 'sandbox' | 'canary' | 'release';

export const views: { id: View; label: string }[] = [
  { id: 'sandbox', label: 'Sandbox' },
  { id: 'canary', label: 'Canary' },
  { id: 'release', label: 'Release Gate' },
];

interface TopFuseBarProps {
  flags: Flags;
  mode: Mode | 'unavailable';
  killSwitchActive: boolean;
  underAttack: boolean;
  onToggleKillSwitch: () => void;
  busy: boolean;
  view: View;
  onViewChange: (view: View) => void;
}

interface Telemetry {
  key: string;
  value: string;
  tone: Tone;
}

function FuseMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="0.5" y="0.5" width="17" height="17" rx="4" stroke="currentColor" strokeOpacity="0.25" />
      <path d="M4 9h3l1.5-3 2 6L12 9h2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function TopFuseBar({
  flags,
  mode,
  killSwitchActive,
  underAttack,
  onToggleKillSwitch,
  busy,
  view,
  onViewChange,
}: TopFuseBarProps) {
  const unavailable = mode === 'unavailable';
  const status: { label: string; tone: Tone } = unavailable
    ? { label: 'API offline', tone: 'bad' }
    : mode === 'live'
      ? { label: 'Live · 2s', tone: 'ok' }
      : { label: 'Fail-Closed', tone: 'warn' };

  const telemetry: Telemetry[] = [
    {
      key: 'agent',
      value: flags.support_agent_enabled ? 'on' : 'off',
      tone: flags.support_agent_enabled ? 'ok' : 'neutral',
    },
    {
      key: 'refund_tool',
      value: killSwitchActive ? 'tripped' : flags.tool_issue_refund ? 'on' : 'off',
      tone: killSwitchActive ? 'bad' : flags.tool_issue_refund ? 'ok' : 'neutral',
    },
    {
      key: 'pii_shield',
      value: flags.pii_strict ? 'strict' : 'base',
      tone: flags.pii_strict ? 'ok' : 'neutral',
    },
    {
      key: 'prompt_canary',
      value: flags.prompt_variants_enabled ? 'on' : 'off',
      tone: flags.prompt_variants_enabled ? 'ok' : 'neutral',
    },
    {
      key: 'kill_switch',
      value: killSwitchActive ? 'tripped' : 'armed',
      tone: killSwitchActive ? 'bad' : 'ok',
    },
  ];
  if (underAttack) telemetry.push({ key: 'attack', value: 'running', tone: 'warn' });

  return (
    <header className="sticky top-0 z-30">
      <div
        className={`border-b border-white/[0.08] bg-canvas/90 backdrop-blur-md ${
          killSwitchActive ? 'border-t-2 border-t-red-500' : ''
        }`}
      >
        <div className="mx-auto flex h-[52px] max-w-[1280px] items-center justify-between gap-4 px-6">
          <div className="flex min-w-0 items-center gap-6">
            <span className="flex items-center gap-2 text-zinc-100">
              <FuseMark />
              <span className="text-sm font-semibold tracking-tight">FuseRail</span>
            </span>
            <nav aria-label="FuseRail views" className="flex items-center gap-0.5 overflow-x-auto">
              {views.map((item) => {
                const selected = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onViewChange(item.id)}
                    aria-current={selected ? 'page' : undefined}
                    className={`h-7 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium transition-colors ${
                      selected ? 'bg-white/[0.08] text-zinc-50' : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden items-center gap-2 text-xs text-zinc-400 sm:flex" role="status">
              <Dot tone={status.tone} />
              {status.label}
            </span>
            <Button
              size="sm"
              variant={killSwitchActive ? 'secondary' : 'danger'}
              onClick={onToggleKillSwitch}
              disabled={busy || unavailable}
            >
              {killSwitchActive ? 'Reset Fuse' : 'Kill Switch'}
            </Button>
          </div>
        </div>
      </div>
      <div className="border-b border-white/[0.06] bg-strip">
        <div className="mx-auto flex h-9 max-w-[1280px] items-center justify-between gap-6 overflow-x-auto px-6 font-mono text-[11px]">
          <dl className="flex items-center gap-5">
            {telemetry.map((item) => (
              <div key={item.key} className="flex items-center gap-1.5 whitespace-nowrap">
                <Dot tone={item.tone} />
                <dt className="text-zinc-500">{item.key}</dt>
                <dd className={item.tone === 'bad' ? 'text-red-400' : item.tone === 'warn' ? 'text-amber-400' : 'text-zinc-300'}>
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>
          <span className="hidden whitespace-nowrap text-zinc-600 lg:inline">
            DefaultFlag(False) · refresh 2s · HITL required
          </span>
        </div>
      </div>
    </header>
  );
}
