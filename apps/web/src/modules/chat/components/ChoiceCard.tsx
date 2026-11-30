import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, PenLine, SendHorizontal } from 'lucide-react';
import type { ChoiceKey, MessageChoices } from '@hive/contracts';
import { useSession, isEditableTarget, isModalOpen, isTypingEvent } from '@/shell';
import { Badge, Button, cn, Markdown, toast } from '@/ui';
import { chatApi } from '../api';
import { applyMessage } from '../cache';
import { choiceKeyFromEvent, choiceLock, expiresInLabel, isLastInTimeline, toggleChoice } from '../choices';
import { timeLabel, type NameLookup } from '../format';
import type { ChatMessage } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

interface ChoiceCardProps {
  message: ChatMessage;
  choices: MessageChoices;
  lookup: NameLookup;
  canWrite: boolean;
  /** no card chrome of its own (inside another surface: the Notice Island) */
  bare?: boolean;
  /** after my answer was posted */
  onAnswered?: () => void;
}

/**
 * A question with lettered options from an agent (hive tool `ask_choices`) or a decision request
 * (PLQ-432 `request_decision`, `hive ask`: a "Waiting for a decision" chip, the asker's context, recommended
 * options, no reply message; the answer resolves the decision). Click, or press the
 * letter while the card has focus, or while it is the last message and nobody is typing. The
 * answer is posted as the person's reply; the card then shows it and stays read-only.
 */
export function ChoiceCard({ message: m, choices, lookup, canWrite, bare = false, onAnswered }: ChoiceCardProps) {
  const { user } = useSession();
  const qc = useQueryClient();
  const questionId = useId();
  const hintId = useId();
  const ref = useRef<HTMLElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const otherRef = useRef<HTMLInputElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [picked, setPicked] = useState<ChoiceKey[]>([]);
  const [otherOpen, setOtherOpen] = useState(false);
  const [other, setOther] = useState('');
  const [sending, setSending] = useState<ChoiceKey[] | 'other' | null>(null);
  const [, rerender] = useState(0);

  const lock = choiceLock(choices, user.id, canWrite);
  const open = lock === null && sending === null;
  const answer = choices.answer;
  const decision = choices.decision;
  // amber while the decision still waits for someone, also on the asker's and other people's screens
  const waiting = lock !== 'answered' && lock !== 'expired' && lock !== 'cancelled' && sending === null;
  const shownKeys = answer?.keys ?? (Array.isArray(sending) ? sending : choices.multiple ? picked : []);

  // the card closes by itself when its time runs out
  useEffect(() => {
    if (!choices.expiresAt || choices.answer) return;
    const ms = new Date(choices.expiresAt).getTime() - Date.now();
    if (ms <= 0 || ms > 2 ** 31 - 1) return;
    const timer = setTimeout(() => rerender((n) => n + 1), ms + 50);
    return () => clearTimeout(timer);
  }, [choices.expiresAt, choices.answer]);

  useEffect(() => {
    if (otherOpen) otherRef.current?.focus();
  }, [otherOpen]);

  const send = async (keys: ChoiceKey[], text?: string) => {
    if (!open) return;
    setSending(text ? (keys.length ? keys : 'other') : keys);
    try {
      const res = await chatApi.answerChoice(m.id, { keys, ...(text ? { other: text } : {}) });
      applyMessage(qc, res.message);
      if (res.reply) applyMessage(qc, res.reply);
      onAnswered?.();
    } catch (err) {
      toast.error(tr('choice.sendFailed'), { description: (err as Error).message });
    } finally {
      setSending(null);
    }
  };

  const pick = (key: ChoiceKey) => {
    if (!open) return;
    if (choices.multiple) setPicked((p) => toggleChoice(p, key));
    else void send([key]);
  };

  const submitMulti = () => {
    const text = otherOpen ? other.trim() : '';
    if (picked.length || text) void send(picked, text || undefined);
  };

  // the letter shortcut for the last card of the timeline, when focus is not in a text field
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingEvent(e) || isModalOpen()) return;
      if (ref.current?.contains(document.activeElement)) return; // handled by the card itself
      if (!isLastInTimeline(ref.current?.closest('[data-message-id]') ?? null)) return;
      const key = choiceKeyFromEvent(e, choices);
      if (!key) return;
      e.preventDefault();
      pick(key);
      optionRefs.current[choices.options.findIndex((o) => o.key === key)]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const onCardKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (!open || isEditableTarget(e.target)) return;
    const key = choiceKeyFromEvent(e.nativeEvent, choices);
    if (key) {
      e.preventDefault();
      setFocusIndex(choices.options.findIndex((o) => o.key === key));
      pick(key);
      return;
    }
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (step && (e.target as HTMLElement).dataset['choiceOption'] !== undefined) {
      e.preventDefault();
      const next = (focusIndex + step + choices.options.length) % choices.options.length;
      setFocusIndex(next);
      optionRefs.current[next]?.focus();
    }
  };

  const hint =
    lock === 'answered'
      ? null
      : lock === 'cancelled'
        ? tr('choice.cancelled')
        : lock === 'expired'
          ? tr('choice.expired')
          : lock === 'not_addressed'
            ? tr('choice.addressedTo', { name: lookup.userName(choices.addressedTo!) })
            : lock === 'no_write'
              ? tr('choice.noWrite')
              : [choices.multiple ? tr('choice.pickMany') : tr('choice.pickOne'), ...(choices.expiresAt ? [tr('choice.expires', { when: expiresInLabel(choices.expiresAt) })] : [])].join(' · ');

  return (
    <section
      ref={ref}
      aria-labelledby={questionId}
      aria-describedby={hint ? hintId : undefined}
      data-choice-card={open ? 'open' : 'closed'}
      onKeyDown={onCardKey}
      className={cn(!bare && 'mt-1 max-w-xl rounded-xl border border-border bg-surface p-3 sm:p-4')}
    >
      {decision && (
        <p className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {waiting ? <Badge tone="waiting">{tr('choice.waiting')}</Badge> : <Badge>{tr('choice.decision')}</Badge>}
          {decision.tokenName && <span>{tr('choice.fromScript', { name: decision.tokenName, author: lookup.actorName(m.author) })}</span>}
        </p>
      )}
      <p id={questionId} className="text-[15px] leading-snug font-semibold text-balance text-fg">
        {choices.question}
      </p>
      {decision?.context && <Markdown className="mt-1 text-sm text-muted [&_p]:my-1">{decision.context}</Markdown>}
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {hint}
          {/* touch screens have no letter keys to press */}
          {open && <span className="pointer-coarse:hidden">{tr('choice.keys', { last: choices.options.at(-1)!.key })}</span>}
        </p>
      )}

      <div role={choices.multiple ? 'group' : 'radiogroup'} aria-labelledby={questionId} className="mt-3 grid gap-1.5">
        {choices.options.map((o, i) => {
          const chosen = shownKeys.includes(o.key);
          const dimmed = Boolean(answer) && !chosen;
          const busy = Array.isArray(sending) && sending.includes(o.key);
          return (
            <button
              key={o.key}
              ref={(el) => {
                optionRefs.current[i] = el;
              }}
              type="button"
              role={choices.multiple ? 'checkbox' : 'radio'}
              aria-checked={chosen}
              aria-disabled={!open || undefined}
              tabIndex={i === focusIndex ? 0 : -1}
              data-choice-option=""
              onFocus={() => setFocusIndex(i)}
              onClick={() => pick(o.key)}
              className={cn(
                'group/option flex min-h-11 w-full items-start gap-3 rounded-lg border px-3 py-2 text-left transition-[background-color,border-color,opacity] duration-150 ease-out',
                chosen ? 'border-accent bg-accent-soft dark:bg-accent/15' : 'border-border bg-surface',
                open && !chosen && 'hover:border-accent/60 hover:bg-surface-2',
                !open && 'cursor-default',
                dimmed && 'opacity-55',
                busy && 'animate-pulse',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-px grid size-6 shrink-0 place-items-center rounded-md text-[13px] font-semibold tabular-nums transition-colors',
                  chosen ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-muted ring-1 ring-inset ring-border group-hover/option:text-fg',
                )}
              >
                {o.key}
              </span>
              <span className="min-w-0 flex-1 py-0.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm leading-5 font-medium text-fg">
                  <span>
                    <span className="sr-only">{o.key}. </span>
                    {o.label}
                  </span>
                  {o.recommended && <Badge>{tr('choice.recommended')}</Badge>}
                </span>
                {o.description && <span className="mt-0.5 block text-xs leading-4 text-muted">{o.description}</span>}
              </span>
              {chosen && (choices.multiple || answer) && <Check className="mt-1 size-4 shrink-0 text-accent-hover dark:text-accent" aria-hidden />}
            </button>
          );
        })}
      </div>

      {answer?.other && (
        <p className="mt-2 rounded-lg border border-accent bg-accent-soft px-3 py-2 text-sm text-fg dark:bg-accent/15">
          <span className="font-medium">{tr('choice.otherLabel')}</span> {answer.other}
        </p>
      )}

      {open && (choices.allowOther || choices.multiple) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {choices.allowOther &&
            (otherOpen ? (
              <form
                className="flex min-w-0 flex-1 basis-64 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (choices.multiple) submitMulti();
                  else if (other.trim()) void send([], other.trim());
                }}
              >
                <label className="sr-only" htmlFor={`${questionId}-other`}>
                  {tr('choice.other')}
                </label>
                <input
                  id={`${questionId}-other`}
                  ref={otherRef}
                  value={other}
                  maxLength={2000}
                  onChange={(e) => setOther(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setOtherOpen(false);
                      optionRefs.current[focusIndex]?.focus();
                    }
                  }}
                  placeholder={tr('choice.otherPlaceholder')}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 text-sm text-fg placeholder:text-subtle focus-visible:border-ring"
                />
                {!choices.multiple && (
                  <Button type="submit" size="sm" variant="primary" disabled={!other.trim()} icon={<SendHorizontal className="size-4" />}>
                    {tr('send')}
                  </Button>
                )}
              </form>
            ) : (
              <Button size="sm" variant="ghost" icon={<PenLine className="size-4" />} onClick={() => setOtherOpen(true)}>
                {tr('choice.otherOpen')}
              </Button>
            ))}
          {choices.multiple && (
            <Button size="sm" variant="primary" className="ml-auto" disabled={picked.length === 0 && !(otherOpen && other.trim())} onClick={submitMulti} icon={<SendHorizontal className="size-4" />}>
              {picked.length ? tr('choice.sendCount', { count: picked.length + (otherOpen && other.trim() ? 1 : 0) }) : tr('send')}
            </Button>
          )}
        </div>
      )}

      {answer && (
        <p className="mt-2.5 text-xs text-muted">
          {answer.userId === user.id ? tr('choice.yours') : tr('choice.answerBy', { name: lookup.userName(answer.userId) })} · <time dateTime={answer.answeredAt}>{timeLabel(answer.answeredAt)}</time>
        </p>
      )}
    </section>
  );
}
