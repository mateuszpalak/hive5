import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { useOrgMembers } from '@/shell';
import { Badge, Button } from '@/ui';
import { Exceptions } from './Exceptions';
import { safetyMessages } from './messages';
import { keepCurrent, rowsOf, sharedOrgSetting, targetFrom, type SafetyPart, type SafetyRow, type SafetySnapshot, type SafetyTarget, type SafetyValues } from './model';
import type { useAutonomyExceptions } from './use-exceptions';
import type { SafetySetup } from './use-safety-setup';
import { valueText } from './values';

function RowState({ row, saved }: { row: SafetyRow; saved: boolean }) {
  const { t } = safetyMessages.useT();
  if (!row.changed) return <Badge tone="neutral">{t('unchanged')}</Badge>;
  return (
    <>
      {row.looser && !saved && <Badge tone="warning">{t('looser')}</Badge>}
      {saved && <Badge tone="success">{t('saved')}</Badge>}
    </>
  );
}

function ReviewRow({ row, saved, onKeep }: { row: SafetyRow; saved: boolean; onKeep: () => void }) {
  const { t } = safetyMessages.useT();
  const before = valueText(row.field, row.before);
  const after = valueText(row.field, row.after);
  const canKeep = row.looser && !saved && targetFrom(row.before)[row.field] === row.before[row.field];
  return (
    <li data-safety-row={row.field} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
      <span className="min-w-0 basis-full text-muted sm:flex-1 sm:basis-40">{t(`field.${row.field}`)}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
        {row.changed && (
          <>
            <span className="sr-only">{t('nowLabel')}</span>
            <span className="text-muted">{before}</span>
            <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-hidden />
            <span className="sr-only">{t('afterLabel')}</span>
          </>
        )}
        <span className={row.changed ? 'font-medium' : ''}>{after}</span>
      </span>
      <span className="flex flex-wrap items-center gap-2 empty:hidden">
        <RowState row={row} saved={saved} />
        {canKeep && (
          <Button size="sm" variant="ghost" onClick={onKeep} aria-label={t('keepField', { field: t(`field.${row.field}`), value: before })}>
            {t('keep')}
          </Button>
        )}
      </span>
    </li>
  );
}

function partNotes(part: SafetyPart, snapshot: SafetySnapshot, target: SafetyTarget, people: number | undefined): string[] {
  const { t } = safetyMessages;
  const notes: string[] = [];
  if (part === 'autonomy' && sharedOrgSetting(snapshot.autonomy)?.level === 'full') notes.push(t('review.full'));
  if (part === 'network') {
    if (snapshot.network.org.allow.length) notes.push(t('review.domainsKept', { count: snapshot.network.org.allow.length }));
    notes.push(t(`review.restriction.${target.restriction}`));
  }
  if (part === 'gates') {
    notes.push(t('review.gatesKept'));
    const needed = Math.max(target.minApprovals ?? 1, 1) + (target.independentReview ? 1 : 0);
    if (people !== undefined && needed > people) notes.push(t('review.tooFewPeople', { count: people }));
  }
  return notes;
}

function Outcome({ setup }: { setup: SafetySetup }) {
  const { t } = safetyMessages.useT();
  const { failure, changedByOthers, pending, saved } = setup;
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure || changedByOthers.length) alert.current?.scrollIntoView?.({ block: 'center' });
  }, [failure, changedByOthers]);
  const names = (parts: readonly SafetyPart[]) => parts.map((part) => t(`part.${part}`)).join(', ');
  const savedNow = names((Object.keys(saved) as SafetyPart[]).filter((part) => !pending.includes(part)));
  if (!failure && !changedByOthers.length) return null;
  return (
    <div ref={alert} role="alert" className="space-y-1 text-sm text-pretty">
      {failure && (
        <p>
          <span className="font-medium text-danger">{failure.part ? t('failed.part', { part: t(`part.${failure.part}`) }) : t('failed.read')}</span>{' '}
          <span className="text-muted">{failure.detail}</span>
        </p>
      )}
      {changedByOthers.length > 0 && <p className="font-medium">{t('review.changedByOthers', { parts: names(changedByOthers) })}</p>}
      <p className="text-muted">{savedNow ? t('failed.savedParts', { parts: savedNow }) : t('failed.nothingSaved')}</p>
      {pending.length > 0 && <p className="text-muted">{t('failed.notSaved', { parts: names(pending) })}</p>}
    </div>
  );
}

function ReviewPart({ part, setup, current, target, notes }: { part: SafetyPart; setup: SafetySetup; current: SafetyValues; target: SafetyTarget; notes: ReactNode }) {
  const { t } = safetyMessages.useT();
  const saved = setup.saved[part];
  const showsSaved = saved !== undefined && !setup.pending.includes(part);
  return (
    <section aria-label={t(`part.${part}`)} className="space-y-2">
      <h4 className="text-sm font-semibold">{t(`part.${part}`)}</h4>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {(showsSaved ? saved : rowsOf(part, current, target)).map((row) => (
          <ReviewRow key={row.field} row={row} saved={showsSaved} onKeep={() => setup.change(keepCurrent(target, row.field, current))} />
        ))}
      </ul>
      {notes}
    </section>
  );
}

export function ReviewStep({ setup, parts, exceptions }: { setup: SafetySetup; parts: readonly SafetyPart[]; exceptions: ReturnType<typeof useAutonomyExceptions> }) {
  const { t } = safetyMessages.useT();
  const members = useOrgMembers();
  const { snapshot, current, target, pending, saved } = setup;
  if (!snapshot || !current || !target) return null;
  return (
    <div className="space-y-5">
      <Outcome setup={setup} />
      {pending.length === 0 && Object.keys(saved).length === 0 && <p className="text-sm">{t('review.nothing')}</p>}
      {parts.map((part) => (
        <ReviewPart
          key={part}
          part={part}
          setup={setup}
          current={current}
          target={target}
          notes={partNotes(part, snapshot, target, members.data?.members.length).map((note) => (
            <p key={note} className="text-small text-pretty text-muted">
              {note}
            </p>
          ))}
        />
      ))}
      {!snapshot.gates && <p className="text-small text-muted">{t('review.gatesOff')}</p>}
      <Exceptions snapshot={snapshot} target={target} exceptions={exceptions} />
      <p className="text-small text-pretty text-muted">{t('review.rulesKept')}</p>
    </div>
  );
}
