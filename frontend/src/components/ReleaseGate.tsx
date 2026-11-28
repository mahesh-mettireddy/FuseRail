import { Check, CircleHelp, GitPullRequestArrow, LockKeyhole, X } from 'lucide-react';
import { useState } from 'react';
import type { ReleaseResponse } from '../api/client';
import { Badge, Button, Card, Terminal } from './ui';

interface ReleaseGateProps {
  experimentId: string | null;
  release: ReleaseResponse | null;
  loading: boolean;
  error: string;
  onRequest: (experimentId: string) => Promise<ReleaseResponse>;
  onDecision: (threadId: string, approved: boolean) => Promise<ReleaseResponse>;
}

export default function ReleaseGate({
  experimentId,
  release,
  loading,
  error,
  onRequest,
  onDecision,
}: ReleaseGateProps) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const waiting = release?.status === 'approval_required';
  const completed = release?.status === 'approved' || release?.status === 'rejected';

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

  const statusTone = release?.status === 'approved' ? 'mint'
    : release?.status === 'rejected' || release?.status === 'unavailable' ? 'danger'
      : release?.status === 'approval_required' ? 'amber' : 'neutral';

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.8fr)]">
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
                </div>
                <p className="mt-2 text-xs leading-5 text-muted">
                  {release?.message ?? 'Select a canary experiment, then request approval. No rollout starts without this checkpoint.'}
                </p>
                {release && <p className="mt-3 break-all font-mono text-[10px] text-muted">thread · {release.thread_id}</p>}
                {experimentId && <p className="mt-1 break-all font-mono text-[10px] text-muted">experiment · {experimentId}</p>}
              </div>
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              {!waiting && !completed && (
                <Button type="button" variant="primary" onClick={requestApproval} disabled={!experimentId || loading || busy}>
                  <LockKeyhole size={14} /> Request human approval
                </Button>
              )}
              {waiting && (
                <>
                  <Button type="button" variant="primary" onClick={() => decide(true)} disabled={busy}>
                    <Check size={14} /> Approve request
                  </Button>
                  <Button type="button" variant="danger" onClick={() => decide(false)} disabled={busy}>
                    <X size={14} /> Reject request
                  </Button>
                </>
              )}
              {completed && <Badge tone={statusTone}>{release?.status === 'approved' ? 'decision recorded' : 'rollout blocked'}</Badge>}
            </div>
            {(error || localError) && (
              <p role="alert" className="mt-4 rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
                {localError || error}
              </p>
            )}
          </div>
          <div className="mt-4 flex gap-2 rounded-lg border border-amber/15 bg-amber/[0.04] p-3 text-xs leading-5 text-amber">
            <CircleHelp className="mt-0.5 shrink-0" size={14} />
            Approval records a human decision in this local release controller. It does not claim that a remote Flagsmith rollout or cleanup PR was executed.
          </div>
        </div>
      </Card>
      <div className="space-y-4">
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
              <Badge tone="neutral">optional</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-line bg-white/[0.02] px-3 py-2.5">
              <span className="text-xs text-slate-300">Earendil Pi agent</span>
              <Badge tone="neutral">optional</Badge>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-white">Token savings meter</h3>
              <p className="mt-1 text-xs text-muted">Measure locally with the included benchmark.</p>
            </div>
            <Badge tone="amber">not measured</Badge>
          </div>
          <Terminal>
            <p className="text-muted">$ python skills/flagsmith-agent-canary/scripts/token_benchmark.py</p>
            <p className="mt-2 text-slate-400">Raw JSON vs. jq projection → token delta</p>
          </Terminal>
          <p className="mt-3 text-[10px] leading-4 text-muted">
            No savings figure is shown until a local benchmark has been run against the same payload.
          </p>
        </Card>
      </div>
    </div>
  );
}
