import { useMemo, useState } from 'react';
import { Bot, RotateCcw } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, Markdown, Select, Spinner, Tabs, cn, toast } from '@/ui';
import { useRestoreVersion, useVersions } from './api';
import { collapseDiff, diffLines, diffStats, type DiffLine } from './diff';
import { formatDateTime, timeAgo } from './labels';
import type { DocVersion } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

type View = 'diff' | 'preview';

/** Version history with a line diff between any two versions and restore. */
export function HistoryPanel({ docId, currentVersion, canRestore }: { docId: string; currentVersion: number; canRestore: boolean }) {
  const versions = useVersions(docId);
  const restore = useRestoreVersion(docId);
  const [selected, setSelected] = useState<number | null>(null);
  const [compareTo, setCompareTo] = useState<number | 'prev'>('prev');
  const [view, setView] = useState<View>('diff');
  const [confirm, setConfirm] = useState(false);

  const list = useMemo(() => versions.data ?? [], [versions.data]);
  const current = list.find((v) => v.version === (selected ?? currentVersion)) ?? list[0];
  const base = useMemo(() => {
    if (!current) return undefined;
    if (compareTo === 'prev') return list.find((v) => v.version < current.version);
    return list.find((v) => v.version === compareTo);
  }, [list, current, compareTo]);

  if (versions.isLoading) return <Spinner className="mx-auto my-10 size-5" />;
  if (!current) return <EmptyState title={tr('noHistory')} />;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6 md:flex-row">
      <ol className="w-full shrink-0 space-y-1 md:w-72" aria-label={tr('versions')}>
        {list.map((v) => (
          <li key={v.version}>
            <VersionItem v={v} active={v.version === current.version} isCurrent={v.version === currentVersion} onClick={() => setSelected(v.version)} />
          </li>
        ))}
      </ol>
      <section className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">{tr('version2', { version: current.version })}</h2>
          {current.version === currentVersion && <Badge tone="success">{tr('currentVersion')}</Badge>}
          <div className="flex-1" />
          <Tabs
            variant="pill"
            items={[
              { id: 'diff', label: tr('changes') },
              { id: 'preview', label: tr('preview') },
            ]}
            value={view}
            onChange={setView}
          />
          {canRestore && current.version !== currentVersion && (
            <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} onClick={() => setConfirm(true)}>
              {tr('restore')}
            </Button>
          )}
        </div>
        {view === 'diff' ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <span>{tr('compareWith')}</span>
              <Select
                value={String(compareTo)}
                onChange={(e) => setCompareTo(e.target.value === 'prev' ? 'prev' : Number(e.target.value))}
                className="w-auto min-w-48"
                aria-label={tr('compareWithVersion')}
              >
                <option value="prev">{tr('previousVersion')}</option>
                {list
                  .filter((v) => v.version !== current.version)
                  .map((v) => (
                    <option key={v.version} value={v.version}>
                      {tr('versionAt', { version: v.version, date: formatDateTime(v.createdAt) })}
                    </option>
                  ))}
              </Select>
            </div>
            <VersionDiff before={base} after={current} />
          </>
        ) : (
          <div className="rounded-xl border border-border bg-surface p-4">
            <h3 className="mb-3 text-lg font-semibold">{current.title}</h3>
            <Markdown>{current.body || tr('emptyMarkdown')}</Markdown>
          </div>
        )}
      </section>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={tr('restoreVersion', { version: current.version })}
        description={tr('theContentOfThisVersion')}
        confirmLabel={tr('restore')}
        loading={restore.isPending}
        onConfirm={() =>
          restore.mutate(current.version, {
            onSuccess: ({ doc }) => {
              setConfirm(false);
              setSelected(doc.version);
              toast.success(tr('restoredSavedAsVersion', { version: doc.version }));
            },
            onError: (err) => toast.error(tr('couldNotRestore'), { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}

function VersionItem({ v, active, isCurrent, onClick }: { v: DocVersion; active: boolean; isCurrent: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active}
      className={cn('flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors', active ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-surface-2')}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        v{v.version}
        {isCurrent && <Badge tone="success">{tr('currentVersion')}</Badge>}
        <span className="ml-auto text-xs font-normal text-subtle" title={formatDateTime(v.createdAt)}>
          {timeAgo(v.createdAt)}
        </span>
      </span>
      <span className="flex items-center gap-1 text-xs text-muted">
        {v.author.kind === 'agent' && <Bot className="size-3" />}
        {v.authorName}
      </span>
      {v.message && <span className="line-clamp-2 text-xs text-subtle">{v.message}</span>}
    </button>
  );
}

function VersionDiff({ before, after }: { before: DocVersion | undefined; after: DocVersion }) {
  const lines = useMemo(() => diffLines(before?.body ?? '', after.body), [before, after]);
  const blocks = useMemo(() => collapseDiff(lines), [lines]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const stats = diffStats(lines);
  const meta: string[] = [];
  if (before && before.title !== after.title) meta.push(tr('title2', { title: before.title, title2: after.title }));
  if (before && before.type !== after.type) meta.push(tr('typeChange', { from: before.type, to: after.type }));
  if (before && before.tags.join(',') !== after.tags.join(','))
    meta.push(tr('tagsChange', { from: before.tags.map((t) => `#${t}`).join(' ') || '–', to: after.tags.map((t) => `#${t}`).join(' ') || '–' }));

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 text-xs">
        <span className="text-success">+{stats.added}</span>
        <span className="text-danger">−{stats.removed}</span>
        <span className="text-muted">{before ? tr('comparedWithVersion', { version: before.version }) : tr('firstVersion')}</span>
      </div>
      {meta.length > 0 && (
        <ul className="space-y-0.5 border-b border-border bg-surface-2 px-3 py-2 text-xs text-muted">
          {meta.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      {stats.added + stats.removed === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-muted">{tr('contentUnchanged')}</p>
      ) : (
        <div className="overflow-x-auto font-mono text-xs leading-5 scrollbar-thin">
          {blocks.map((b, i) =>
            b.kind === 'lines' || expanded.has(i) ? (
              b.lines.map((l, j) => <DiffRow key={`${i}-${j}`} line={l} />)
            ) : (
              <button key={i} type="button" className="block w-full bg-surface-2 px-3 py-1 text-left text-muted hover:text-fg" onClick={() => setExpanded((s) => new Set(s).add(i))}>
                {tr('showUnchangedLines', { count: b.count })}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  return (
    <div className={cn('flex min-w-max', line.kind === 'add' && 'bg-success-soft', line.kind === 'del' && 'bg-danger-soft')}>
      <span className="w-10 shrink-0 pr-2 text-right text-subtle select-none">{line.oldNo ?? ''}</span>
      <span className="w-10 shrink-0 pr-2 text-right text-subtle select-none">{line.newNo ?? ''}</span>
      <span className={cn('w-4 shrink-0 select-none', line.kind === 'add' ? 'text-success' : line.kind === 'del' ? 'text-danger' : 'text-subtle')}>
        {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
      </span>
      <span className="pr-4 whitespace-pre">{line.text || ' '}</span>
    </div>
  );
}
