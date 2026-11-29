import { Check, Copy, GitPullRequest, RefreshCw } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import type { ReleaseResponse, SkillXrayResponse } from '../api/client';
import { pct, signed } from '../lib/format';
import { Button, Callout, Card, Dot, PageHeader, Tag, type Tone } from './ui';

interface ReleaseGateProps {
  experimentId: string | null;
  experimentDecision: 'promote' | 'continue' | 'reject' | null;
  guardrailTripped: boolean;
  interval: { low: number; high: number; unit: 'relative' | 'pp' } | null;
  winProbability: number | null;
  /** Server can write to Flagsmith (Admin API key + CLI configured). */
  remoteWrites: boolean;
  release: ReleaseResponse | null;
  loading: boolean;
  error: string;
  xray: SkillXrayResponse | null;
  xrayLoading: boolean;
  xrayError: string;
  onRefreshXray: () => void;
  onRequest: (experimentId: string) => Promise<ReleaseResponse>;
  onDecision: (threadId: string, approved: boolean) => Promise<ReleaseResponse>;
  onReset: () => void;
}

type CopyTarget = 'skill' | 'pr';

const toneIcon: Record<Tone, string> = {
  neutral: 'border-white/[0.12] text-zinc-400',
  ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
  bad: 'border-red-500/40 bg-red-500/10 text-red-400',
};

const toneTitle: Record<Tone, string> = {
  neutral: 'text-zinc-100',
  ok: 'text-emerald-400',
  warn: 'text-amber-400',
  bad: 'text-red-400',
};

interface DiffRow {
  kind: 'file' | 'hunk' | 'add' | 'del' | 'ctx';
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

/** Parse a unified diff into rows with old/new line numbers. */
function parseDiff(diff: string): { rows: DiffRow[]; files: number; additions: number; deletions: number } {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('diff --git')) {
      files += 1;
      const match = / b\/(.+)$/.exec(line);
      rows.push({ kind: 'file', oldNo: null, newNo: null, text: match?.[1] ?? line });
    } else if (line.startsWith('---') || line.startsWith('+++')) {
      continue;
    } else if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        oldNo = Number(match[1]);
        newNo = Number(match[2]);
      }
      rows.push({ kind: 'hunk', oldNo: null, newNo: null, text: line });
    } else if (line.startsWith('+')) {
      additions += 1;
      rows.push({ kind: 'add', oldNo: null, newNo: newNo++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      deletions += 1;
      rows.push({ kind: 'del', oldNo: oldNo++, newNo: null, text: line.slice(1) });
    } else {
      rows.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line.startsWith(' ') ? line.slice(1) : line });
    }
  }
  return { rows, files, additions, deletions };
}

/** Lightweight JSON tinting: keys, strings, and literals. */
function tintJson(source: string): ReactNode {
  const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  const parts: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > last) parts.push(<Fragment key={key++}>{source.slice(last, match.index)}</Fragment>);
    if (match[1] && match[2]) {
      parts.push(<span key={key++} className="text-sky-300/90">{match[1]}</span>);
      parts.push(<Fragment key={key++}>{match[2]}</Fragment>);
    } else if (match[1]) {
      parts.push(<span key={key++} className="text-zinc-300">{match[1]}</span>);
    } else {
      parts.push(<span key={key++} className="text-violet-300/90">{match[0]}</span>);
    }
    last = pattern.lastIndex;
  }
  if (last < source.length) parts.push(<Fragment key={key++}>{source.slice(last)}</Fragment>);
  return parts;
}

/** Section headings of SKILL.md, i.e. the workflow the skill takes an agent through. */
function skillOutline(markdown: string): string[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

/** CLI tools the skill actually invokes, detected from its shell code blocks. */
function skillCliTools(markdown: string): string[] {
  const blocks = [...markdown.replace(/\r\n/g, '\n').matchAll(/```(?:sh|text)\n([\s\S]*?)```/g)].map((match) => match[1] ?? '').join('\n');
  const candidates: [string, RegExp][] = [
    ['flagsmith', /^\s*(?:skills\/\S+|flagsmith)\b/m],
    ['--json --jq', /--jq\b/],
    ['git', /^\s*git\s/m],
    ['grep', /^\s*grep\s/m],
    ['gh', /^\s*gh\s/m],
  ];
  return candidates.filter(([, pattern]) => pattern.test(blocks)).map(([name]) => name);
}

function formatInterval(interval: ReleaseGateProps['interval']): string {
  if (!interval) return '—';
  const unit = interval.unit === 'relative' ? '%' : 'pp';
  return `${signed(interval.low, 1, unit)} to ${signed(interval.high, 1, unit)}`;
}

export default function ReleaseGate({
  experimentId,
  experimentDecision,
  guardrailTripped,
  interval,
  winProbability,
  remoteWrites,
  release,
  loading,
  error,
  xray,
  xrayLoading,
  xrayError,
  onRefreshXray,
  onRequest,
  onDecision,
  onReset,
}: ReleaseGateProps) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const [copyMessage, setCopyMessage] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  const waiting = release?.status === 'approval_required';
  const approveBlockedByPolicy = guardrailTripped || experimentDecision === 'reject';
  const advisoryHold = approveBlockedByPolicy || experimentDecision === 'continue';

  const requestApproval = async () => {
    if (!experimentId || busy) return;
    setBusy(true);
    setLocalError('');
    try {
      await onRequest(experimentId);
    } catch (requestError) {
      setLocalError(requestError instanceof Error ? requestError.message : 'Release request failed.');
    } finally {
      setBusy(false);
    }
  };

  const decide = async (approved: boolean) => {
    if (!release || busy) return;
    setBusy(true);
    setLocalError('');
    try {
      await onDecision(release.thread_id, approved);
    } catch (requestError) {
      setLocalError(requestError instanceof Error ? requestError.message : 'Approval could not be recorded.');
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (target: CopyTarget, text: string, successLabel: string) => {
    setCopyMessage('');
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(target);
      setCopyMessage(successLabel);
    } catch (copyError) {
      setCopied(null);
      setCopyFailed(true);
      setCopyMessage(copyError instanceof Error ? copyError.message : 'Clipboard access failed.');
    }
  };

  const state: { title: string; tone: Tone } = !release
    ? experimentId
      ? { title: 'Ready for human review', tone: 'neutral' }
      : { title: 'Run a canary first', tone: 'neutral' }
    : release.status === 'approval_required'
      ? { title: 'Awaiting Human Approval', tone: 'warn' }
      : release.status === 'approved'
        ? release.remote_promoted === true
          ? { title: 'Approved & promoted in Flagsmith', tone: 'ok' }
          : release.remote_promoted === false
            ? { title: 'Approved · Flagsmith rollout failed', tone: 'warn' }
            : { title: 'Approved', tone: 'ok' }
        : release.status === 'rejected'
          ? { title: 'Rejected', tone: 'bad' }
          : { title: release.status === 'unavailable' ? 'Gate unavailable' : 'Request not found', tone: 'bad' };

  const subtitle = release?.message
    ?? (experimentId
      ? 'LangGraph pauses at interrupt() until a human decides.'
      : 'Launch the arena or a replay to create an experiment.');

  const canaryStatus: { label: string; tone: Tone } = !experimentDecision
    ? { label: '—', tone: 'neutral' }
    : guardrailTripped
      ? { label: 'breach', tone: 'bad' }
      : { label: 'clear', tone: 'ok' };

  const auditTimestamp = release?.audit_timestamp
    ? Number.isNaN(Date.parse(release.audit_timestamp))
      ? release.audit_timestamp
      : new Date(release.audit_timestamp).toLocaleString()
    : null;

  const diff = release?.status === 'approved' && release.cleanup_diff ? parseDiff(release.cleanup_diff) : null;
  const keptShare = xray && xray.raw_tokens > 0 ? Math.min(100, (xray.jq_tokens / xray.raw_tokens) * 100) : 0;
  const skillSteps = xray ? skillOutline(xray.skill_markdown) : [];
  const skillTools = xray ? skillCliTools(xray.skill_markdown) : [];

  // Where the agent stops and asks a person: the LangGraph interrupt() boundary.
  const steps: { label: string; detail: string; tone: Tone; done: boolean }[] = [
    { label: 'Agent proposes', detail: 'canary result', tone: experimentId ? 'ok' : 'neutral', done: Boolean(experimentId) },
    {
      label: 'interrupt()',
      detail: 'graph paused',
      tone: !release
        ? 'neutral'
        : release.status === 'unavailable' || release.status === 'not_found'
          ? 'bad'
          : waiting
            ? 'warn'
            : 'ok',
      done: Boolean(release),
    },
    {
      label: 'Human decision',
      detail: release?.status === 'approved'
        ? release.remote_promoted === true
          ? 'approved · promoted'
          : 'approved'
        : release?.status === 'rejected'
          ? 'rejected'
          : 'pending',
      tone: release?.status === 'approved' ? 'ok' : release?.status === 'rejected' ? 'bad' : 'neutral',
      done: release?.status === 'approved' || release?.status === 'rejected',
    },
    {
      label: 'Cleanup PR',
      detail: diff ? 'diff ready' : release?.status === 'rejected' ? 'not created' : 'after approval',
      tone: diff ? 'ok' : 'neutral',
      done: Boolean(diff),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Release Gate" subtitle="The agent stops here and waits for a human yes." />

      <Card className="overflow-hidden">
        <div className="flex items-start gap-3 px-5 py-4">
          <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border ${toneIcon[state.tone]}`}>
            <GitPullRequest size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className={`text-sm font-semibold ${toneTitle[state.tone]}`}>{state.title}</h2>
            <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>
          </div>
          {experimentDecision && <Tag tone={experimentDecision === 'promote' && !guardrailTripped ? 'ok' : experimentDecision === 'continue' && !guardrailTripped ? 'warn' : 'bad'}>{experimentDecision}</Tag>}
        </div>

        <ol aria-label="Approval flow" className="grid grid-cols-2 gap-px border-t border-white/[0.06] bg-white/[0.06] sm:grid-cols-4">
          {steps.map((step, index) => (
            <li key={step.label} className="flex items-center gap-2.5 bg-surface px-5 py-2.5">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border font-mono text-[10px] ${toneIcon[step.tone]}`}>
                {step.done ? <Check size={11} /> : index + 1}
              </span>
              <span className="min-w-0">
                <span className={`block truncate text-xs font-medium ${step.label === 'interrupt()' ? 'font-mono' : ''} ${step.tone === 'neutral' ? 'text-zinc-400' : toneTitle[step.tone]}`}>
                  {step.label}
                </span>
                <span className="block truncate font-mono text-[11px] text-faint">{step.detail}</span>
              </span>
            </li>
          ))}
        </ol>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-white/[0.06] px-5 py-3 font-mono text-[11px] sm:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-faint">thread</dt>
            <dd className="truncate text-zinc-300" title={release?.thread_id}>{release ? release.thread_id.slice(0, 8) : '—'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-faint">95% CI</dt>
            <dd className="truncate tabular-nums text-zinc-300">{formatInterval(interval)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-faint">P(win)</dt>
            <dd className="tabular-nums text-zinc-300">{winProbability !== null ? pct(winProbability) : '—'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-faint">guardrail</dt>
            <dd className="flex items-center gap-1.5 text-zinc-300">
              <Dot tone={canaryStatus.tone} />
              <span className={canaryStatus.tone === 'bad' ? 'text-red-400' : ''}>{canaryStatus.label}</span>
            </dd>
          </div>
        </dl>

        {advisoryHold && experimentId && (
          <Callout tone={approveBlockedByPolicy ? 'bad' : 'warn'} role="status" className="mx-5 mb-4">
            {guardrailTripped
              ? 'Guardrail regressed during the canary. Approval is blocked fail-closed.'
              : experimentDecision === 'reject'
                ? 'Posterior evidence favors control. Approval is blocked fail-closed.'
                : 'Evidence has not passed the 95% promotion threshold. Reject or collect more sessions.'}
          </Callout>
        )}

        {(error || localError) && (
          <Callout tone="bad" role="alert" className="mx-5 mb-4">{localError || error}</Callout>
        )}

        {release?.remote_error && (
          <Callout tone="warn" role="status" className="mx-5 mb-4">
            Flagsmith rollout did not run.{' '}
            <span className="font-mono text-[11px] text-muted">{release.remote_error}</span>
          </Callout>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-elevated/60 px-5 py-3">
          <p className="text-xs text-muted">
            {remoteWrites
              ? 'Approval sets prompt_variant candidate to 100% in Flagsmith.'
              : 'Records a decision only. No remote rollout runs.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {!release && (
              <Button variant="primary" onClick={() => void requestApproval()} disabled={!experimentId || loading || busy}>
                Request Human Approval
              </Button>
            )}
            {waiting && (
              <>
                <Button variant="danger" onClick={() => void decide(false)} disabled={busy}>
                  Reject
                </Button>
                <Button
                  variant={advisoryHold ? 'secondary' : 'success'}
                  onClick={() => void decide(true)}
                  disabled={busy || approveBlockedByPolicy}
                  title={advisoryHold ? 'The canary has not met the promotion rule' : undefined}
                >
                  Approve &amp; Generate Cleanup PR
                </Button>
              </>
            )}
            {release && !waiting && (
              <Button variant="ghost" onClick={onReset} disabled={busy}>
                Reset gate
              </Button>
            )}
          </div>
        </div>
      </Card>

      {diff && release && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <h2 className="text-sm font-medium text-zinc-100">Cleanup PR</h2>
              <span className="font-mono text-[11px] tabular-nums text-muted">
                {diff.files} files · <span className="text-emerald-400">+{diff.additions}</span>{' '}
                <span className="text-red-400">−{diff.deletions}</span>
              </span>
            </div>
            <Tag>preview</Tag>
          </div>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full border-collapse font-mono text-[11.5px] leading-5">
              <tbody>
                {diff.rows.map((row, index) => {
                  if (row.kind === 'file') {
                    return (
                      <tr key={index} className="border-y border-white/[0.06] bg-elevated">
                        <td colSpan={3} className="px-4 py-1.5 text-zinc-300">{row.text}</td>
                      </tr>
                    );
                  }
                  if (row.kind === 'hunk') {
                    return (
                      <tr key={index} className="bg-sky-500/[0.05]">
                        <td colSpan={3} className="px-4 py-0.5 text-sky-300/70">{row.text}</td>
                      </tr>
                    );
                  }
                  const rowTone = row.kind === 'add' ? 'bg-emerald-500/[0.08]' : row.kind === 'del' ? 'bg-red-500/[0.08]' : '';
                  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
                  const signTone = row.kind === 'add' ? 'text-emerald-400' : row.kind === 'del' ? 'text-red-400' : 'text-faint';
                  return (
                    <tr key={index} className={rowTone}>
                      <td className="w-10 select-none px-2 text-right tabular-nums text-faint">{row.oldNo ?? ''}</td>
                      <td className="w-10 select-none px-2 text-right tabular-nums text-faint">{row.newNo ?? ''}</td>
                      <td className="whitespace-pre pr-4 text-zinc-300">
                        <span className={`select-none pr-2 ${signTone}`}>{sign}</span>
                        {row.text}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {release.pr_command && (
            <div className="flex items-center gap-3 border-t border-white/[0.08] px-5 py-3">
              <code className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-zinc-400">
                $ {release.pr_command}
              </code>
              <Button size="sm" variant="secondary" onClick={() => void copyText('pr', release.pr_command ?? '', 'PR command copied.')}>
                {copied === 'pr' ? <Check size={12} /> : <Copy size={12} />}
                {copied === 'pr' ? 'Copied' : 'Copy'}
              </Button>
            </div>
          )}
          {auditTimestamp && (
            <p className="border-t border-white/[0.06] px-5 py-2 font-mono text-[11px] text-faint">
              audit · approved {auditTimestamp} · thread {release.thread_id}
            </p>
          )}
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-zinc-100">JSON Token Diet X-Ray</h2>
            <p className="text-xs text-muted">cl100k_base token counts</p>
          </div>
          <div className="flex items-center gap-2">
            <Tag tone={xray?.source === 'live_cli' ? 'ok' : 'neutral'}>
              {xray?.source === 'live_cli' ? 'live_cli' : 'offline sample'}
            </Tag>
            <Button size="sm" variant="ghost" className="w-7 px-0" onClick={onRefreshXray} disabled={xrayLoading} aria-label="Refresh Flagsmith X-Ray">
              <RefreshCw size={12} className={xrayLoading ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>

        <div className="space-y-5 px-5 py-5">
          {xrayError && <Callout tone="bad" role="alert">{xrayError}</Callout>}
          {xray?.error && (
            <Callout tone="neutral" role="status">
              Live CLI query unavailable, so this shows the checked-in sample.{' '}
              <span className="font-mono text-[11px] text-muted">{xray.error}</span>
            </Callout>
          )}

          <div>
            <div className="flex items-baseline justify-between gap-3 font-mono text-[13px] tabular-nums">
              <span className="text-zinc-300">
                {xray ? <>{xray.raw_tokens} → {xray.jq_tokens} tokens</> : '— tokens'}
              </span>
              <span className={xray ? 'text-emerald-400' : 'text-faint'}>
                {xray ? `−${xray.savings_pct.toFixed(1)}%` : '—'}
              </span>
            </div>
            <div className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
              <span className="absolute inset-y-0 left-0 rounded-full bg-emerald-500 transition-all duration-500" style={{ width: `${keptShare}%` }} />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <CodePane
              title="Raw API Payload"
              meta={xray ? `${xray.raw_tokens} tokens` : '—'}
              body={xrayLoading ? 'Loading…' : xray ? tintJson(xray.raw_json) : xrayError || '—'}
            />
            <CodePane
              title="Flagsmith CLI --json --jq"
              meta={xray ? `${xray.jq_tokens} tokens` : '—'}
              body={xrayLoading ? 'Loading…' : xray ? tintJson(xray.projected_json) : xrayError || '—'}
            />
          </div>

          {xray && (
            <code className="block break-all border-t border-white/[0.06] pt-4 font-mono text-[11px] leading-5 text-muted">
              $ {xray.query_command}
            </code>
          )}
        </div>
      </Card>

      {xray && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-zinc-100">Agent Skill · flagsmith-agent-canary</h2>
              <p className="text-xs text-muted">One Flagsmith job, start to finish, over the CLI</p>
            </div>
            <div className="flex items-center gap-3">
              {copyMessage && (
                <span role="status" className={`text-xs ${copyFailed ? 'text-red-400' : 'text-zinc-400'}`}>{copyMessage}</span>
              )}
              <Button variant="secondary" onClick={() => void copyText('skill', xray.skill_markdown, 'SKILL.md copied.')}>
                {copied === 'skill' ? <Check size={13} /> : <Copy size={13} />}
                Copy SKILL.md
              </Button>
            </div>
          </div>
          <ol className="grid gap-px bg-white/[0.06] sm:grid-cols-2 lg:grid-cols-4">
            {skillSteps.map((step, index) => (
              <li key={step} className="flex items-baseline gap-3 bg-surface px-5 py-3">
                <span className="font-mono text-[11px] tabular-nums text-faint">{String(index + 1).padStart(2, '0')}</span>
                <span className="text-[13px] text-zinc-200">{step}</span>
              </li>
            ))}
          </ol>
          {skillTools.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] px-5 py-3">
              <span className="font-mono text-[11px] text-muted">chains</span>
              {skillTools.map((tool) => <Tag key={tool} className="normal-case">{tool}</Tag>)}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

function CodePane({ title, meta, body }: { title: string; meta: string; body: ReactNode }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-white/[0.08] bg-canvas">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
        <span className="truncate font-mono text-[11px] font-medium text-zinc-400">{title}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">{meta}</span>
      </div>
      <pre className="max-h-64 overflow-auto p-3 font-mono text-[11px] leading-5 text-muted">{body}</pre>
    </div>
  );
}
