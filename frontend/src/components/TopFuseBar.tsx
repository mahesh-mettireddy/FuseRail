import type { Flags, Mode } from '../api/client';
import { Button, Dot, focusRing, type Tone } from './ui';

export type View = 'sandbox' | 'canary' | 'release';

export const views: { id: View; label: string; short: string }[] = [
  { id: 'sandbox', label: 'Sandbox', short: 'Sandbox' },
  { id: 'canary', label: 'Canary', short: 'Canary' },
  { id: 'release', label: 'Release Gate', short: 'Release' },
];

export interface FuseNotice {
  text: string;
  tone: Tone;
}

interface TopFuseBarProps {
  flags: Flags;
  mode: Mode | 'unavailable';
  killSwitchActive: boolean;
  underAttack: boolean;
  onToggleKillSwitch: () => void;
  busy: boolean;
  view: View;
  onViewChange: (view: View) => void;
  notice: FuseNotice | null;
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

const noticeText: Record<Tone, string> = {
  neutral: 'text-zinc-300',
  ok: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-red-400',
};

export default function TopFuseBar({
  flags,
  mode,
  killSwitchActive,
  underAttack,
  onToggleKillSwitch,
  busy,
  view,
  onViewChange,
  notice,
}: TopFuseBarProps) {
  const unavailable = mode === 'unavailable';
  const status: { label: string; tone: Tone } = unavailable
    ? { label: 'API offline', tone: 'bad' }
    : mode === 'live'
      ? { label: 'Live · 2s', tone: 'ok' }
      : { label: 'Fail-Closed', tone: 'warn' };

  const onOff = (key: string): Telemetry => ({
    key,
    value: flags[key] ? 'on' : 'off',
    tone: flags[key] ? 'ok' : 'neutral',
  });
  // Real Flagsmith feature names, so the strip maps 1:1 to the dashboard.
  const telemetry: Telemetry[] = [
    onOff('support_agent_enabled'),
    {
      key: 'tool_issue_refund',
      value: killSwitchActive ? 'tripped' : flags.tool_issue_refund ? 'on' : 'off',
      tone: killSwitchActive ? 'bad' : flags.tool_issue_refund ? 'ok' : 'neutral',
    },
    onOff('pii_strict'),
    onOff('prompt_variants_enabled'),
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
        <div className="mx-auto flex h-[52px] max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 sm:gap-6">
            <span className="flex items-center gap-2 text-zinc-100">
              <FuseMark />
              <span className="hidden text-sm font-semibold tracking-tight sm:inline">FuseRail</span>
            </span>
            <nav aria-label="FuseRail views" className="flex items-center gap-0.5">
              {views.map((item) => {
                const selected = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onViewChange(item.id)}
                    aria-current={selected ? 'page' : undefined}
                    className={`h-7 whitespace-nowrap rounded-md px-2 text-[13px] font-medium transition-colors sm:px-2.5 ${focusRing} ${
                      selected ? 'bg-white/[0.08] text-zinc-50' : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <span className="sm:hidden">{item.short}</span>
                    <span className="hidden sm:inline">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="flex items-center gap-2 text-xs text-zinc-400" role="status" title={status.label}>
              <Dot tone={status.tone} />
              <span className="hidden sm:inline">{status.label}</span>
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
        <div className="mx-auto flex h-9 max-w-[1280px] items-center justify-between gap-6 px-4 font-mono text-[11px] sm:px-6">
          <div className="flex min-w-0 items-center gap-4 overflow-x-auto [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none] xl:[mask-image:none]">
            <span className="shrink-0 text-faint">flagsmith</span>
            <dl className="flex items-center gap-4">
              {telemetry.map((item) => (
                <div key={item.key} className="flex items-center gap-1.5 whitespace-nowrap">
                  <Dot tone={item.tone} />
                  <dt className="text-muted">{item.key}</dt>
                  <dd className={item.tone === 'bad' ? 'text-red-400' : item.tone === 'warn' ? 'text-amber-400' : 'text-zinc-300'}>
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <span
            role="status"
            aria-live="polite"
            className={`hidden shrink-0 whitespace-nowrap lg:inline ${notice ? noticeText[notice.tone] : 'text-faint'}`}
          >
            {notice ? notice.text : 'DefaultFlag(False) · 2s refresh'}
          </span>
        </div>
      </div>
    </header>
  );
}
