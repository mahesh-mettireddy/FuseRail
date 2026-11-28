import { AlertTriangle, Check, CircleHelp, Copy, GitPullRequestArrow, LockKeyhole, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { ReleaseResponse, SkillXrayResponse } from '../api/client';
import { Badge, Button, Card, Terminal } from './ui';

interface ReleaseGateProps {
  experimentId: string | null;
  experimentDecision: 'promote' | 'continue' | 'reject' | null;
  guardrailTripped: boolean;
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

export default function ReleaseGate({
  experimentId,
  experimentDecision,
  guardrailTripped,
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
  const [copiedTarget, setCopiedTarget] = useState<'skill' | 'pr' | null>(null);
  const [copyMessage, setCopyMessage] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  const waiting = release?.status === 'approval_required';
  const completed = release?.status === 'approved' || release?.status === 'rejected';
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

  const copyText = async (target: 'skill' | 'pr', text: string, successLabel: string) => {
    setCopyMessage('');
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setCopyMessage(successLabel);
    } catch (copyError) {
      setCopiedTarget(null);
      setCopyFailed(true);
      setCopyMessage(copyError instanceof Error ? copyError.message : 'Clipboard access failed.');
    }
  };

  const statusTone = release?.status === 'approved' ? 'mint'
    : release?.status === 'rejected' || release?.status === 'unavailable' ? 'danger'
      : release?.status === 'approval_required' ? 'amber' : 'neutral';

  const formattedAuditTimestamp = release?.audit_timestamp
    ? Number.isNaN(Date.parse(release.audit_timestamp))
      ? release.audit_timestamp
      : new Date(release.audit_timestamp).toLocaleString()
    : null;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.75fr)]">
      <Card className="overflow-hidden">
        <div className="border-b border-line px-5 py-4 md:px-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-semibold text-white">Release Gate</h2>
                <Badge tone="amber"><LockKeyhole size={11} />single HITL boundary</Badge>
              </div>
              <p className="mt-1 text-xs text-muted">One explicit human decision before a production rollout.</p>
            </div>
            <span className="font-mono text-[10px] text-muted">VIEW 03 / 03</span>
          </div>
        </div>
        <div className="p-5 md:p-6">
          <div className="rounded-xl border border-line bg-[#0c0f15] p-4 md:p-5">
            <div className="flex items-start gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-amber/20 bg-amber/10 text-amber">
                <GitPullRequestArrow size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">Production rollout request</h3>
                  <Badge tone={statusTone}>{release?.status ?? 'not requested'}</Badge>
                  {experimentDecision && (
                    <Badge tone={experimentDecision === 'promote' && !guardrailTripped ? 'mint' : 'danger'}>
                      canary · {guardrailTripped ? 'guardrail tripped' : experimentDecision}
                    </Badge>
                  )}
                </div>
                <p className="mt-2 text-xs leading-5 text-muted">
                  {release?.message ?? 'Run a canary experiment first, then request approval. No rollout starts without this checkpoint.'}
                </p>
                {release && <p className="mt-3 break-all font-mono text-[10px] text-muted">thread · {release.thread_id}</p>}
                {experimentId && <p className="mt-1 break-all font-mono text-[10px] text-muted">experiment · {experimentId}</p>}
              </div>
            </div>
            {advisoryHold && experimentId && (
              <div role="status" className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.06] px-3 py-2.5 text-xs text-rose-200">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" />
                <span>
                  {guardrailTripped
                    ? 'Policy gate: guardrail regressed during canary replay. Approval is blocked fail-closed; reject rollout.'
                    : experimentDecision === 'reject'
                      ? 'Policy gate: posterior evidence rejected the candidate in favor of control. Approval is blocked fail-closed.'
                      : 'Policy advisor: canary evidence has not passed the 95% promotion threshold. Reject or collect more sessions.'}
                </span>
              </div>
            )}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {!release && (
                <Button type="button" variant="primary" onClick={requestApproval} disabled={!experimentId || loading || busy}>
                  <LockKeyhole size={14} /> Request human approval
                </Button>
              )}
              {waiting && (
                <>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => decide(true)}
                    disabled={busy || approveBlockedByPolicy}
                  >
                    <Check size={14} /> Approve request
                  </Button>
                  <Button type="button" variant="danger" onClick={() => decide(false)} disabled={busy}>
                    <X size={14} /> Reject request
                  </Button>
                </>
              )}
              {release && !waiting && (
                <>
                  <Badge tone={statusTone}>
                    {completed
                      ? release.status === 'approved' ? 'decision recorded' : 'rollout blocked'
                      : release.status}
                  </Badge>
                  <Button type="button" variant="ghost" className="px-2.5 py-1.5 text-xs" onClick={onReset} disabled={busy}>
                    <RotateCcw size={12} /> Reset gate
                  </Button>
                </>
              )}
            </div>
            {(error || localError) && (
              <p role="alert" className="mt-4 rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
                {localError || error}
              </p>
            )}
            {release?.status === 'approved' && release.cleanup_diff && (
              <details className="mt-5 overflow-hidden rounded-lg border border-line bg-[#080a0f]" open>
                <summary className="cursor-pointer border-b border-line px-3 py-2.5 text-xs font-medium text-slate-200">
                  Generated Cleanup PR Diff · preview only
                </summary>
                <pre className="max-h-72 overflow-auto p-3 font-mono text-[10px] leading-5">
                  {release.cleanup_diff.split('\n').map((line, index) => {
                    const added = line.startsWith('+') && !line.startsWith('+++');
                    const removed = line.startsWith('-') && !line.startsWith('---');
                    return (
                      <span
                        key={`${index}-${line}`}
                        className={added ? 'text-mint' : removed ? 'text-danger' : 'text-slate-400'}
                      >
                        {line}{'\n'}
                      </span>
                    );
                  })}
                </pre>
                {formattedAuditTimestamp && (
                  <p className="border-t border-line px-3 py-2 font-mono text-[10px] text-muted">
                    HITL audit · {formattedAuditTimestamp}
                  </p>
                )}
                {release.pr_command && (
                  <Terminal title="fuserail · cleanup PR">
                    <div className="flex items-start justify-between gap-2">
                      <p className="break-all text-muted">$ {release.pr_command}</p>
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0 px-2 py-1 text-[10px]"
                        onClick={() => void copyText('pr', release.pr_command ?? '', 'PR command copied.')}
                      >
                        {copiedTarget === 'pr' ? <Check size={11} /> : <Copy size={11} />}
                        {copiedTarget === 'pr' ? 'Copied' : 'Copy'}
                      </Button>
                    </div>
                    <p className="mt-2 text-[10px] text-amber">Preview only — no PR was created.</p>
                  </Terminal>
                )}
              </details>
            )}
          </div>
          <div className="mt-4 flex gap-2 rounded-lg border border-amber/15 bg-amber/[0.04] p-3 text-xs leading-5 text-amber">
            <CircleHelp className="mt-0.5 shrink-0" size={14} />
            Approval records a human decision in this local release controller. It does not claim that a remote Flagsmith rollout or cleanup PR was executed.
          </div>
        </div>
      </Card>

      <Card className="p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">Pi + CLI harness</h3>
            <p className="mt-1 text-xs text-muted">Optional local tools; absent binaries stay offline.</p>
          </div>
          <Badge tone="neutral">local only</Badge>
        </div>
        <div className="mt-5 space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-line bg-white/[0.02] px-3 py-2.5">
            <span className="text-xs text-slate-300">Flagsmith CLI v2</span>
            <Badge tone={xray?.source === 'flagsmith-cli' ? 'mint' : 'neutral'}>
              {xray?.source === 'flagsmith-cli' ? 'live' : 'offline sample'}
            </Badge>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-line bg-white/[0.02] px-3 py-2.5">
            <span className="text-xs text-slate-300">Earendil Pi agent</span>
            <Badge tone="neutral">optional</Badge>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-line bg-white/[0.02] px-3 py-2.5">
            <span className="text-xs text-slate-300">LangGraph MemorySaver</span>
            <Badge tone={release?.status === 'unavailable' ? 'danger' : 'mint'}>
              {release?.status === 'unavailable' ? 'unavailable' : 'checkpointed'}
            </Badge>
          </div>
        </div>
      </Card>

      <Card className="col-span-full p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">JSON Token Diet X-Ray</h3>
            <p className="mt-1 text-xs text-muted">Raw Flagsmith API JSON compared with the surgical <code className="font-mono text-slate-300">--json --jq</code> CLI projection.</p>
          </div>
          <div className="flex items-center gap-2">
            {xray && (
              <Badge tone="mint" className="font-mono tabular-nums">
                {xray.savings_pct.toFixed(1)}% token reduction
              </Badge>
            )}
            <Badge tone={xray?.source === 'flagsmith-cli' ? 'mint' : 'amber'}>
              {xray?.source === 'flagsmith-cli' ? 'live CLI' : 'offline sample'}
            </Badge>
            <Button type="button" variant="ghost" className="px-2 py-1 text-xs" onClick={onRefreshXray} disabled={xrayLoading} aria-label="Refresh Flagsmith X-Ray">
              <RefreshCw size={12} className={xrayLoading ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>
        {xrayError && (
          <p role="alert" className="mt-3 rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
            {xrayError}
          </p>
        )}
        {xray?.error && (
          <p role="status" className="mt-3 rounded-lg border border-amber/20 bg-amber/5 px-3 py-2 text-xs text-amber">
            {xray.error}
          </p>
        )}
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="min-w-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Raw Flagsmith JSON</p>
              <Badge tone="danger" className="font-mono tabular-nums">{xray ? `${xray.raw_tokens} tokens` : '—'}</Badge>
            </div>
            <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-[#080a0f] p-3 font-mono text-[10px] leading-5 text-rose-200">
              {xrayLoading ? 'Loading token sample…' : xray?.raw_json ?? xrayError}
            </pre>
          </div>
          <div className="min-w-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">CLI --json --jq</p>
              <Badge tone="mint" className="font-mono tabular-nums">
                {xray ? `${xray.jq_tokens} tokens · ${xray.savings_pct.toFixed(1)}% saved` : '—'}
              </Badge>
            </div>
            <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-[#080a0f] p-3 font-mono text-[10px] leading-5 text-mint">
              {xrayLoading ? 'Loading projection…' : xray?.projected_json ?? xrayError}
            </pre>
          </div>
        </div>
        {xray && (
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 flex-1 break-all rounded-lg border border-line bg-[#080a0f] px-3 py-2 font-mono text-[10px] leading-4 text-slate-400">
              $ {xray.query_command}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void copyText('skill', xray.skill_markdown, 'SKILL.md copied.')}
              >
                {copiedTarget === 'skill' ? <Check size={14} /> : <Copy size={14} />}
                Copy SKILL.md
              </Button>
              {copyMessage && (
                <span role="status" className={`text-[10px] ${copyFailed ? 'text-danger' : 'text-mint'}`}>
                  {copyMessage}
                </span>
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
