import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Check, ExternalLink, Hand, X } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, Button, Card, Markdown, Textarea, toast } from '@/ui';
import { useAgents, useDecideApproval } from './api';
import { AgentAvatar } from './components';
import { pretty, relativeTime } from './format';
import type { AgentApproval } from './types';

/** A pending human decision requested by a running agent. */
export function ApprovalCard({ approval, showAgent = false, compact = false }: { approval: AgentApproval; showAgent?: boolean; compact?: boolean }) {
  const { user, hasRole } = useSession();
  const navigate = useNavigate();
  const { data: agents } = useAgents();
  const agent = agents?.find((a) => a.id === approval.agentId);
  const decide = useDecideApproval();
  const [comment, setComment] = useState('');
  const [withComment, setWithComment] = useState(false);
  const canDecide = approval.actingUserId === user.id || hasRole('admin');

  const submit = (decision: 'approve' | 'reject') =>
    decide.mutate(
      { id: approval.id, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) },
      {
        onSuccess: () => toast.success(decision === 'approve' ? 'Zatwierdzono' : 'Odrzucono'),
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );

  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        {showAgent && agent ? <AgentAvatar agent={agent} size="sm" /> : <Hand className="mt-0.5 size-5 shrink-0 text-waiting-ink" />}
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {showAgent && agent ? `${agent.name} · ` : ''}
              {approval.kind === 'tool' ? 'prosi o zgodę na operację' : 'prosi o decyzję'} · {relativeTime(approval.createdAt)}
            </p>
            <p className="font-medium break-words">{approval.title}</p>
            <Badge tone="waiting" className="mt-1.5">
              {canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}
            </Badge>
          </div>
          {approval.detail && !compact && (
            <div className="max-h-64 overflow-y-auto rounded-lg bg-surface p-3 text-sm scrollbar-thin">
              <Markdown>{approval.detail}</Markdown>
            </div>
          )}
          {approval.kind === 'tool' && approval.input !== null && approval.input !== undefined && !compact && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted select-none">Szczegóły wywołania</summary>
              <pre className="mt-1 max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs scrollbar-thin">{pretty(approval.input)}</pre>
            </details>
          )}
          {canDecide ? (
            <>
              {withComment && <Textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Komentarz dla agenta (opcjonalnie)" className="min-h-16" aria-label="Komentarz" />}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" icon={<Check className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'approve'} disabled={decide.isPending} onClick={() => submit('approve')}>
                  Zatwierdź
                </Button>
                <Button size="sm" variant="outline" icon={<X className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'reject'} disabled={decide.isPending} onClick={() => submit('reject')}>
                  Odrzuć
                </Button>
                {!withComment && (
                  <Button size="sm" variant="ghost" onClick={() => setWithComment(true)}>
                    Dodaj komentarz
                  </Button>
                )}
                {showAgent && (
                  <Button size="sm" variant="ghost" className="ml-auto" icon={<ExternalLink className="size-4" />} onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: approval.runId } })}>
                    Przebieg
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-muted">Decyzję podejmuje osoba, w imieniu której działa agent.</p>
          )}
        </div>
      </div>
    </Card>
  );
}
