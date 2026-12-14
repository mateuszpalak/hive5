import { useEffect, useRef, useState } from 'react';
import { XCircle } from 'lucide-react';
import { detectMac, isEditableTarget, isModalOpen, matchesShortcut, shortcutKeys } from '@/shell';
import { Button, HoldButton, Textarea } from '@/ui';
import { workflowsMessages } from '../messages';
import { runMessages } from './run-messages';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

const IS_MAC = detectMac();

export const GATE_SHORTCUTS = { approve: 'mod+enter', reject: 'r', back: 'escape' } as const;

function Keys({ keys }: { keys: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden>
      {shortcutKeys(keys, IS_MAC).map((k, i) => (
        <kbd key={i} className="min-w-5 rounded-xs border border-line-strong px-1 py-px text-center font-mono text-2xs leading-4 text-muted">
          {k === 'Enter' ? '↵' : k}
        </kbd>
      ))}
    </span>
  );
}

function ShortcutHints({ rejecting, canApprove }: { rejecting: boolean; canApprove: boolean }) {
  const hint = (keys: string, label: string) => (
    <span className="inline-flex items-center gap-1">
      <Keys keys={keys} /> {label}
    </span>
  );
  return (
    <p className="hidden items-center justify-end gap-x-3 gap-y-1 text-xs text-subtle pointer-fine:flex pointer-fine:flex-wrap" data-testid="gate-shortcuts">
      {rejecting ? (
        <>
          {hint(GATE_SHORTCUTS.approve, tr('sendTheRejection'))}
          {hint(GATE_SHORTCUTS.back, tr('back2'))}
        </>
      ) : (
        <>
          {canApprove && hint(GATE_SHORTCUTS.approve, tr('approve2'))}
          {hint(GATE_SHORTCUTS.reject, tr('reject3'))}
        </>
      )}
    </p>
  );
}

export function GateActions({
  blockReason,
  note,
  pending,
  onSubmit,
}: {
  blockReason: string | null;
  note: string | null;
  pending: boolean;
  onSubmit: (decision: 'approve' | 'reject', comment: string) => Promise<boolean>;
}) {
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const submit = async (decision: 'approve' | 'reject') => {
    if (pending) return;
    if (decision === 'approve' && blockReason) return;
    if (decision === 'reject' && !comment.trim()) return;
    if (await onSubmit(decision, comment.trim())) {
      setComment('');
      setRejecting(false);
    }
  };

  const live = useRef({ submit, rejecting, comment, blockReason });
  live.current = { submit, rejecting, comment, blockReason };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isModalOpen()) return;
      const s = live.current;
      const inOwnComment = e.target === commentRef.current;
      const typing = isEditableTarget(e.target);
      if (matchesShortcut(e, GATE_SHORTCUTS.approve, IS_MAC)) {
        if (typing && !inOwnComment) return;
        e.preventDefault();
        if (s.rejecting) {
          if (s.comment.trim()) void s.submit('reject');
          else commentRef.current?.focus();
        } else if (!s.blockReason) void s.submit('approve');
        return;
      }
      if (typing) return;
      if (!s.rejecting && matchesShortcut(e, GATE_SHORTCUTS.reject, IS_MAC)) {
        e.preventDefault();
        setRejecting(true);
        requestAnimationFrame(() => commentRef.current?.focus());
        return;
      }
      if (s.rejecting && matchesShortcut(e, GATE_SHORTCUTS.back, IS_MAC)) setRejecting(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const modKeys = IS_MAC ? 'Meta+Enter' : 'Control+Enter';
  return (
    <div className="sticky bottom-0 z-10 -mx-4 -mb-4 space-y-2 border-t border-line bg-panel px-4 py-3" data-testid="gate-actions">
      <Textarea
        ref={commentRef}
        aria-label={rejecting ? tr('whatNeedsFixing') : tr('comment')}
        rows={rejecting ? 3 : 2}
        placeholder={rejecting ? tr('whatNeedsFixingRequired') : tr('commentOptional')}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      {blockReason && !rejecting && <p className="text-small text-danger">{blockReason}</p>}
      {!blockReason && !rejecting && note && <p className="text-small text-muted">{note}</p>}
      <div className="flex items-center gap-2">
        {rejecting ? (
          <>
            <Button size="lg" variant="ghost" onClick={() => setRejecting(false)} aria-keyshortcuts="Escape">
              {tr('back')}
            </Button>
            <Button size="lg" variant="danger" className="flex-1" disabled={!comment.trim()} loading={pending} onClick={() => void submit('reject')} aria-keyshortcuts={modKeys}>
              {tr('reject')}
            </Button>
          </>
        ) : (
          <>
            <Button size="lg" variant="secondary" icon={<XCircle className="size-3.5" />} onClick={() => setRejecting(true)} aria-keyshortcuts="R">
              {tr('reject2')}
            </Button>
            <span className="flex flex-1 [&>span]:flex-1 [&_button]:w-full">
              <HoldButton size="lg" variant="primary" disabled={!!blockReason} loading={pending} onConfirm={() => void submit('approve')}>
                {rt('holdToApprove')}
              </HoldButton>
            </span>
          </>
        )}
      </div>
      <ShortcutHints rejecting={rejecting} canApprove={!blockReason} />
    </div>
  );
}
