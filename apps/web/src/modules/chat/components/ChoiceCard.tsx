import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, PenLine, SendHorizontal } from 'lucide-react';
import type { ChoiceKey, ChoiceOption, MessageChoices } from '@hive/contracts';
import { useSession, isEditableTarget, isModalOpen, isTypingEvent } from '@/shell';
import { Badge, Button, cn, Markdown, toast } from '@/ui';
import { chatApi } from '../api';
import { applyMessage } from '../cache';
import { choiceKeyFromEvent, choiceLock, expiresInLabel, isLastInTimeline, toggleChoice } from '../choices';
import { timeLabel, type NameLookup } from '../format';
import type { ChatMessage } from '../types';
import { chatComponentMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = chatComponentMessages;

interface ChoiceCardProps {
  message: ChatMessage;
  choices: MessageChoices;
  lookup: NameLookup;
  canWrite: boolean;
  bare?: boolean;
  onAnswered?: () => void;
}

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
  const waiting = lock !== 'answered' && lock !== 'expired' && lock !== 'cancelled' && sending === null;
  const shownKeys = answer?.keys ?? (Array.isArray(sending) ? sending : choices.multiple ? picked : []);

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
      toast.error(tr('choice.sendFailed'), { description: errorMessage(err) });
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

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingEvent(e) || isModalOpen()) return;
      if (ref.current?.contains(document.activeElement)) return;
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
      className={cn(!bare && 'card-quiet mt-1 max-w-xl p-3')}
    >
      {decision && (
        <p className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {waiting ? <Badge tone="waiting">{tr('choice.waiting')}</Badge> : <Badge>{tr('choice.decision')}</Badge>}
          {decision.tokenName && <span>{tr('choice.fromScript', { name: decision.tokenName, author: lookup.actorName(m.author) })}</span>}
        </p>
      )}
      <p id={questionId} className="text-sm font-medium text-balance text-ink">
        {choices.question}
      </p>
      {decision?.context && <Markdown className="mt-1 text-sm text-muted [&_p]:my-1">{decision.context}</Markdown>}
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {hint}
          {open && <span className="pointer-coarse:hidden">{tr('choice.keys', { last: choices.options.at(-1)!.key })}</span>}
        </p>
      )}

      <div role={choices.multiple ? 'group' : 'radiogroup'} aria-labelledby={questionId} className="-mx-1.5 mt-2 grid gap-px">
        {choices.options.map((o, i) => {
          const chosen = shownKeys.includes(o.key);
          const dimmed = Boolean(answer) && !chosen;
          const busy = Array.isArray(sending) && sending.includes(o.key);
          return (
            <ChoiceOptionRow
              key={o.key}
              option={o}
              ref={(el) => {
                optionRefs.current[i] = el;
              }}
              role={choices.multiple ? 'checkbox' : 'radio'}
              chosen={chosen}
              open={open}
              dimmed={dimmed}
              busy={busy}
              checkMark={chosen && (choices.multiple || Boolean(answer))}
              focusable={i === focusIndex}
              onFocus={() => setFocusIndex(i)}
              onPick={() => pick(o.key)}
            />
          );
        })}
      </div>

      {answer?.other && (
        <p className="mt-2 rounded-sm bg-selected px-3 py-2 text-sm text-ink">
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
                  className="h-control-md min-w-0 flex-1 rounded-sm border border-line-strong bg-panel px-2.5 text-sm text-ink placeholder:text-subtle focus-visible:border-honey focus-visible:shadow-ring-honey"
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

interface ChoiceOptionRowProps {
  option: ChoiceOption;
  ref: Ref<HTMLButtonElement>;
  role: 'checkbox' | 'radio';
  chosen: boolean;
  open: boolean;
  dimmed: boolean;
  busy: boolean;
  checkMark: boolean;
  focusable: boolean;
  onFocus: () => void;
  onPick: () => void;
}

function ChoiceOptionRow({ option: o, ref, role, chosen, open, dimmed, busy, checkMark, focusable, onFocus, onPick }: ChoiceOptionRowProps) {
  return (
    <button
      ref={ref}
      type="button"
      role={role}
      aria-checked={chosen}
      aria-disabled={!open || undefined}
      tabIndex={focusable ? 0 : -1}
      data-choice-option=""
      onFocus={onFocus}
      onClick={onPick}
      className={cn(
        'group/option flex min-h-control-md w-full items-center gap-2.5 rounded-sm px-1.5 py-1 text-left transition-[background-color,opacity] duration-150 ease-out',
        chosen && 'bg-selected',
        open && !chosen && 'hover:bg-selected',
        !open && 'cursor-default',
        dimmed && 'opacity-55',
        busy && 'animate-pulse',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid h-[1.125rem] min-w-[1.125rem] shrink-0 place-items-center rounded-xs border px-1 font-mono text-[10.5px] font-medium transition-colors',
          chosen ? 'border-honey bg-honey text-on-honey' : 'border-line-strong text-muted group-hover/option:text-ink',
        )}
      >
        {o.key}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-ink">
          <span className="sr-only">{o.key}. </span>
          {o.label}
        </span>
        {o.recommended && <span className="block text-xs text-muted sm:sr-only">{tr('choice.recommended')}</span>}
        {o.description && <span className="mt-0.5 block text-small text-muted">{o.description}</span>}
      </span>
      {o.recommended && (
        <span className="shrink-0 text-xs text-muted max-sm:hidden" aria-hidden>
          {tr('choice.recommended')}
        </span>
      )}
      {checkMark && <Check className="size-4 shrink-0 text-on-waiting" aria-hidden />}
    </button>
  );
}
