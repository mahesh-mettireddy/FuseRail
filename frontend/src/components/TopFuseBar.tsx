import { AlertOctagon, Radio, ShieldCheck, WifiOff } from 'lucide-react';
import type { Flags, Mode } from '../api/client';
import { Badge, Button } from './ui';

interface TopFuseBarProps {
  flags: Flags;
  mode: Mode | 'unavailable';
  killSwitchActive: boolean;
  onToggleKillSwitch: () => void;
  busy: boolean;
}

const fuseLabels = [
  ['support_agent_enabled', 'Agent'],
  ['tool_issue_refund', 'Refund tool'],
  ['pii_strict', 'PII strict'],
  ['prompt_variants_enabled', 'Prompt variants'],
] as const;

export default function TopFuseBar({
  flags,
  mode,
  killSwitchActive,
  onToggleKillSwitch,
  busy,
}: TopFuseBarProps) {
  const offline = mode !== 'live';
  return (
    <header className="sticky top-0 z-30 flex min-h-14 items-center justify-between gap-4 border-b border-line bg-canvas/90 px-4 backdrop-blur-xl md:px-8">
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-mint/20 bg-mint/10 text-mint">
          <ShieldCheck size={17} />
        </div>
        <div className="flex items-baseline gap-2">
          <span className="font-semibold tracking-tight text-white">FuseRail</span>
          <span className="hidden text-[10px] uppercase tracking-[0.17em] text-muted sm:inline">
            runtime safety
          </span>
        </div>
        <div className="hidden items-center gap-1.5 lg:flex">
          {fuseLabels.map(([key, label]) => (
            <Badge key={key} tone={flags[key] ? 'mint' : 'neutral'}>
              <span className={`h-1.5 w-1.5 rounded-full ${flags[key] ? 'bg-mint' : 'bg-slate-600'}`} />
              {label}
            </Badge>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge tone={offline ? 'amber' : 'mint'}>
          {offline ? <WifiOff size={12} /> : <Radio size={12} />}
          {mode === 'unavailable' ? 'API unavailable · offline replay' : offline ? 'fail-closed · offline replay' : 'live flags'}
        </Badge>
        <Button
          variant={killSwitchActive ? 'danger' : 'secondary'}
          className="px-2.5 py-2 text-xs"
          onClick={onToggleKillSwitch}
          disabled={busy || mode === 'unavailable'}
          aria-label={killSwitchActive ? 'Clear emergency kill switch' : 'Activate emergency kill switch'}
        >
          <AlertOctagon size={14} />
          <span className="hidden sm:inline">{killSwitchActive ? 'Fuse active' : 'Emergency fuse'}</span>
        </Button>
      </div>
    </header>
  );
}
