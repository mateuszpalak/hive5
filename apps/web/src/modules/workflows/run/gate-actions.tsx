import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { XCircle } from 'lucide-react';
import { detectMac, formatShortcut, isEditableTarget, isModalOpen, matchesShortcut } from '@/shell';
import { Button, ConfirmDialog, HoldButton, Textarea } from '@/ui';
import type { GateAnswers } from '../document-review/use-gate-document';
import { documentReviewMessages } from '../document-review/messages';
import { workflowsMessages } from '../messages';
import { runMessages } from './run-messages';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;
const { t: dt } = documentReviewMessages;

const NO_QUESTIONS: GateAnswers = { ready: true, ownAnswer: false, unanswered: 0, withAnswers: (comment) => comment };

const IS_MAC = detectMac();

export const GATE_SHORTCUTS = { approve: 'mod+enter', reject: 'r', back: 'escape' } as const;

export const GateFooterContext = createContext<HTMLElement | null>(null);

const tip = (keys: string) => rt('shortcutHint', { keys: formatShortcut(keys, IS_MAC) });

export function GateActions({
  blockReason,
  note,
  pending,
  onSubmit,
  answers = NO_QUESTIONS,
}: {
  blockReason: string | null;
  note: string | null;
  pending: boolean;
  onSubmit: (decision: 'approve' | 'reject', comment: string) => Promise<boolean>;
  answers?: GateAnswers;
}) {
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const [confirming, setConfirming] = useState(false);
  const mayReject = comment.trim().length > 0 || answers.ownAnswer;
  const send = async (decision: 'approve' | 'reject') => {
    const sent = await onSubmit(decision, answers.withAnswers(comment.trim()));
    setConfirming(false);
    if (!sent) return;
    setComment('');
    setRejecting(false);
  };
  const submit = async (decision: 'approve' | 'reject') => {
    if (pending || !answers.ready) return;
    if (decision === 'approve' && blockReason) return;
    if (decision === 'reject' && !mayReject) return;
    if (decision === 'approve' && answers.unanswered > 0) setConfirming(true);
    else await send(decision);
  };

  const live = useRef({ submit, rejecting, mayReject, blockReason });
  live.current = { submit, rejecting, mayReject, blockReason };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || isModalOpen()) return;
      const s = live.current;
      const inOwnComment = e.target === commentRef.current;
      const typing = isEditableTarget(e.target);
      if (matchesShortcut(e, GATE_SHORTCUTS.approve, IS_MAC)) {
        if (typing && !inOwnComment) return;
        e.preventDefault();
        if (s.rejecting) {
          if (s.mayReject) void s.submit('reject');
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

  const footer = useContext(GateFooterContext);
  const modKeys = IS_MAC ? 'Meta+Enter' : 'Control+Enter';
  const actions = (
    <div className={footer ? 'space-y-2 px-4 py-3' : 'sticky bottom-0 z-1 space-y-2 border-t border-line bg-bg py-3'} data-testid="gate-actions">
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
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => void send('approve')}
        title={dt('confirm.title')}
        description={dt('confirm.text', { count: answers.unanswered })}
        confirmLabel={dt('confirm.go')}
        loading={pending}
      />
      <div className="flex items-center gap-2">
        {rejecting ? (
          <>
            <Button size="lg" variant="ghost" onClick={() => setRejecting(false)} aria-keyshortcuts="Escape" title={tip(GATE_SHORTCUTS.back)}>
              {tr('back')}
            </Button>
            <Button
              size="lg"
              variant="danger"
              className="flex-1"
              disabled={!mayReject || !answers.ready}
              loading={pending}
              onClick={() => void submit('reject')}
              aria-keyshortcuts={modKeys}
              title={tip(GATE_SHORTCUTS.approve)}
            >
              {tr('reject')}
            </Button>
          </>
        ) : (
          <>
            <Button size="lg" variant="secondary" icon={<XCircle className="size-3.5" />} onClick={() => setRejecting(true)} aria-keyshortcuts="R" title={tip(GATE_SHORTCUTS.reject)}>
              {tr('reject2')}
            </Button>
            <span className="flex flex-1 [&>span]:flex-1 [&_button]:w-full">
              <HoldButton
                size="lg"
                variant="primary"
                hint={rt('holdToApproveHint', { keys: formatShortcut(GATE_SHORTCUTS.approve, IS_MAC) })}
                disabled={!!blockReason || !answers.ready}
                loading={pending}
                onConfirm={() => void submit('approve')}
              >
                {rt('holdToApprove')}
              </HoldButton>
            </span>
          </>
        )}
      </div>
    </div>
  );
  return footer ? createPortal(actions, footer) : actions;
}
