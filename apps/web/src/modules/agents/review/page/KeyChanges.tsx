import { useId, useState } from 'react';
import { Check, CircleHelp, MessageSquareCode } from 'lucide-react';
import { errorMessage, type DiffComment, type DiffLineRange, type KeyChange, type ReviewBrief } from '@hive/contracts';
import { Badge, Button, Tabs, Textarea, toast } from '@/ui';
import { useCreateComment, type CommentScope } from '../comments-api';
import { CommentableDiff, type LineTalk } from '../DiffComments';
import { lineAddress } from '../diff-rows';
import { reviewMessages } from '../messages';
import { useMarkKeyChange } from './brief-api';
import { KeyChangeNotes } from './Opinions';
import { reviewPageMessages } from './page.messages';
import { AskForm } from './Questions';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewPageMessages;

export interface ReviewActions {
  scope: CommentScope;
  comments: readonly DiffComment[];
  readOnly: string | null;
  talk: LineTalk;
  onOpenFile: (path: string) => void;
}

function firstChangedLine(change: KeyChange): DiffLineRange | null {
  const line = change.file.hunks.flatMap((h) => h.lines).find((l) => l.kind !== 'context');
  const at = line ? lineAddress(line) : null;
  return at ? { path: change.file.path, side: at.side, start: at.no, end: at.no } : null;
}

const isShown = (file: KeyChange['file'], at: Pick<DiffLineRange, 'side' | 'end'>): boolean => file.hunks.some((h) => h.lines.some((l) => (at.side === 'old' ? l.oldNo : l.newNo) === at.end));

function AskForChange({ range, version, scope, onDone }: { range: DiffLineRange; version: number; scope: CommentScope; onDone: () => void }) {
  const [body, setBody] = useState('');
  const create = useCreateComment(scope);
  const id = useId();
  const add = () =>
    create.mutate({ ...range, body: body.trim(), version }, { onSuccess: onDone, onError: (err) => toast.error(reviewMessages.t('comments.addFailed'), { description: errorMessage(err) }) });
  return (
    <form
      className="w-full space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) add();
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        {t('key.askLabel', { path: range.path })}
      </label>
      <Textarea id={id} rows={2} autoFocus maxLength={10_000} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" loading={create.isPending} disabled={!body.trim()}>
          {t('key.askAdd')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {reviewMessages.t('cancel')}
        </Button>
      </div>
    </form>
  );
}

function KeyChangeCard({ change, brief, actions }: { change: KeyChange; brief: ReviewBrief; actions: ReviewActions }) {
  const [form, setForm] = useState<'change' | 'question' | null>(null);
  const mark = useMarkKeyChange(brief.reviewId, brief.version);
  const { file, reasons, checked, hiddenLines } = change;
  const showsCode = file.hunks.length > 0 && !checked;
  const range = firstChangedLine(change);
  const setChecked = (value: boolean) => mark.mutate({ keyChangeId: change.id, checked: value }, { onError: (err) => toast.error(t('key.saveFailed'), { description: errorMessage(err) }) });
  const comments = actions.comments.filter((c) => c.version === brief.version && c.path === file.path);
  const questions = actions.talk.questions.filter((q) => q.path === file.path);
  const inCode = new Set(showsCode ? questions.filter((q) => isShown(file, q)) : []);
  const below = questions.filter((q) => !inCode.has(q));
  const canAsk = actions.talk.canAsk && range !== null;
  return (
    <li className="overflow-hidden rounded-xl border border-line" data-testid="key-change" data-checked={checked || undefined}>
      <div className="space-y-1.5 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {reasons.map((reason) => (
            <Badge key={reason} tone="warning">
              {t(`reason.${reason}`)}
            </Badge>
          ))}
          <h3 className="min-w-0 flex-1 basis-64 text-sm font-medium">{reasons.map((reason) => t(`why.${reason}`)).join(' ')}</h3>
        </div>
        <KeyChangeNotes notes={change.notes} />
        {!showsCode && <p className="font-mono text-small break-all text-muted">{file.path}</p>}
      </div>
      {showsCode && (
        <div className="border-t border-line p-3">
          <CommentableDiff
            quiet
            files={[file]}
            mode="unified"
            scope={actions.scope}
            version={brief.version}
            comments={comments}
            readOnly={actions.readOnly}
            talk={{ ...actions.talk, questions: [...inCode] }}
          />
        </div>
      )}
      {below.length > 0 && (
        <div aria-label={reviewTalkMessages.t('ask.list')} role="group" className="space-y-2 border-t border-line p-3">
          {below.map(actions.talk.render)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        {checked ? (
          <>
            <Badge tone="success">{t('key.checked')}</Badge>
            <Button size="sm" variant="ghost" onClick={() => setChecked(false)}>
              {t('key.undo')}
            </Button>
          </>
        ) : form === 'change' && range ? (
          <AskForChange range={range} version={brief.version} scope={actions.scope} onDone={() => setForm(null)} />
        ) : form === 'question' && range ? (
          <AskForm range={range} onAsk={actions.talk.ask} onDone={() => setForm(null)} />
        ) : (
          actions.readOnly === null && (
            <>
              <Button size="sm" variant="outline" icon={<Check className="size-4" />} onClick={() => setChecked(true)}>
                {t('key.good')}
              </Button>
              {range && (
                <Button size="sm" variant="outline" icon={<MessageSquareCode className="size-4" />} onClick={() => setForm('change')}>
                  {t('key.ask')}
                </Button>
              )}
              {canAsk && (
                <Button size="sm" variant="ghost" icon={<CircleHelp className="size-4" />} onClick={() => setForm('question')}>
                  {reviewTalkMessages.t('ask.button')}
                </Button>
              )}
            </>
          )
        )}
        <button
          type="button"
          onClick={() => actions.onOpenFile(file.path)}
          className="ml-auto min-h-control-sm text-sm font-medium text-link underline-offset-2 hover:underline pointer-coarse:min-h-touch"
        >
          {hiddenLines > 0 ? t('key.more', { count: hiddenLines }) : t('key.openFile')}
        </button>
      </div>
    </li>
  );
}

type Show = 'new' | 'all';

export function KeyChanges({ brief, actions }: { brief: ReviewBrief; actions: ReviewActions }) {
  const [show, setShow] = useState<Show>('new');
  if (!brief.keyChanges.length) return null;
  const shown = brief.since !== null && show === 'new' ? brief.keyChanges.filter((k) => k.isNew) : brief.keyChanges;
  return (
    <section aria-label={t('keys.title')} className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-base font-semibold">{t('keys.title')}</h2>
        {brief.since !== null && (
          <Tabs<Show>
            variant="pill"
            items={[
              { id: 'new', label: t('keys.new') },
              { id: 'all', label: t('keys.all') },
            ]}
            value={show}
            onChange={setShow}
          />
        )}
      </div>
      {actions.readOnly === null && shown.length > 0 && <p className="text-sm text-muted max-sm:hidden">{reviewMessages.t('comments.howToShort')}</p>}
      {shown.length === 0 && <p className="text-sm text-muted">{t('keys.noneNew', { version: brief.since ?? 0 })}</p>}
      <ol className="space-y-3">
        {shown.map((change) => (
          <KeyChangeCard key={change.id} change={change} brief={brief} actions={actions} />
        ))}
      </ol>
    </section>
  );
}
