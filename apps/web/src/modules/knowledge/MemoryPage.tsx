import { useEffect, useState } from 'react';
import { Brain, Check, Pencil, Trash2 } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, ListEmpty, ListGroup, SectionToolbar, SettingsWell, Spinner, Textarea, shortcutTooltip, toast } from '@/ui';
import { useMemories, useMemoryMutations } from './api';
import { KNOWLEDGE_CONTENT, KNOWLEDGE_WIDTH, KnowledgeHeader, TagList, TagsInput } from './components';
import { formatDateTime, timeAgo } from './labels';
import { SearchModeNote } from './semantic';
import type { MemoryItem } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

/** /knowledge/memory: "My memory": personal facts agents acting for me know about. */
export function MemoryPage() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const memories = useMemories(debounced);
  const { add, update, remove } = useMemoryMutations();
  const [content, setContent] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [deleting, setDeleting] = useState<MemoryItem | null>(null);

  const submit = () => {
    if (!content.trim()) return;
    add.mutate(
      { content: content.trim(), tags },
      {
        onSuccess: () => {
          setContent('');
          setTags([]);
          toast.success(t('remembered'));
        },
        onError: (err) => toast.error(t('couldNotSave'), { description: (err as Error).message }),
      },
    );
  };

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader section="memory" title={t('myMemory')} description={t('yourAgreementsAndPreferencesAgents')} />
      <SectionToolbar
        width={KNOWLEDGE_WIDTH}
        search={{ value: q, onChange: setQ, placeholder: t('searchMemoryPlaceholder'), label: t('searchMemory'), hint: t('searchMemoryWordsOrMeaning') }}
        below={
          debounced &&
          memories.data && (
            <p className="text-xs text-muted">
              <SearchModeNote mode={memories.data.mode} fallback={memories.data.fallback} />
            </p>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={KNOWLEDGE_CONTENT}>
          <div className="max-w-3xl space-y-6">
            {/* the new entry is a form well (D69): the fields, then "Remember" in its footer row */}
            <SettingsWell
              as="form"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              actions={
                <Button type="submit" variant="primary" icon={<Brain className="size-4" />} loading={add.isPending} disabled={!content.trim()} title={shortcutTooltip(t('remember'), 'mod+enter')}>
                  {t('remember')}
                </Button>
              }
            >
              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submit();
                  }
                }}
                placeholder={t('whatShouldIRememberE')}
                aria-label={t('newMemoryEntry')}
                maxLength={20000}
              />
              <TagsInput value={tags} onChange={setTags} />
            </SettingsWell>

            {memories.isLoading ? (
              <Spinner className="mx-auto my-8 size-5" />
            ) : (memories.data?.memories.length ?? 0) === 0 ? (
              <ListEmpty icon={<Brain />}>{debounced ? t('nothingFoundTryOtherWords') : t('addFactsPreferencesAndDecisions')}</ListEmpty>
            ) : (
              <ListGroup aria-label={t('myMemory')}>
                {memories.data!.memories.map((m) => (
                  <MemoryRow key={m.id} memory={m} onEdit={() => setEditing(m)} onDelete={() => setDeleting(m)} />
                ))}
              </ListGroup>
            )}
          </div>
        </div>
      </div>
      <EditMemoryDialog memory={editing} saving={update.isPending} onClose={() => setEditing(null)} onSave={(id, next) => update.mutateAsync({ id, ...next })} />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        danger
        title={t('forgetThisEntry')}
        description={deleting?.content.slice(0, 200)}
        confirmLabel={t('delete')}
        loading={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => setDeleting(null),
            onError: (err) => toast.error(t('couldNotDelete'), { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}

/** one memory entry: its full text (it wraps, unlike a row's second line), the time and tags; Edit / Delete on hover */
function MemoryRow({ memory, onEdit, onDelete }: { memory: MemoryItem; onEdit: () => void; onDelete: () => void }) {
  return (
    <li className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-hover">
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-sm whitespace-pre-wrap break-words">{memory.content}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span title={formatDateTime(memory.createdAt)}>{timeAgo(memory.createdAt)}</span>
          <TagList tags={memory.tags} />
        </div>
      </div>
      <div className="flex shrink-0 gap-0.5 transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
        <Button size="icon-sm" variant="ghost" aria-label={t('edit2')} title={t('edit2')} onClick={onEdit}>
          <Pencil className="size-4" />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={t('delete')} title={t('delete')} onClick={onDelete}>
          <Trash2 className="size-4" />
        </Button>
      </div>
    </li>
  );
}

/** editing an entry is a dialog form (D63): [Cancel] [Save], Save off until something changed */
function EditMemoryDialog({
  memory,
  saving,
  onClose,
  onSave,
}: {
  memory: MemoryItem | null;
  saving: boolean;
  onClose: () => void;
  onSave: (id: string, v: { content: string; tags: string[] }) => Promise<unknown>;
}) {
  const [content, setContent] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => {
    if (!memory) return;
    setContent(memory.content);
    setTags(memory.tags);
  }, [memory]);
  const changed = !!memory && (content !== memory.content || tags.join(',') !== memory.tags.join(','));
  const save = () => {
    if (!memory || !content.trim()) return;
    void onSave(memory.id, { content: content.trim(), tags })
      .then(onClose)
      .catch((err: Error) => toast.error(t('couldNotSave'), { description: err.message }));
  };
  return (
    <Dialog
      open={memory !== null}
      onClose={onClose}
      title={t('editMemoryEntry')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" icon={<Check className="size-4" />} loading={saving} disabled={!content.trim() || !changed} onClick={save}>
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Textarea value={content} onChange={(e) => setContent(e.target.value)} aria-label={t('entryContent')} maxLength={20000} autoFocus />
        <TagsInput value={tags} onChange={setTags} />
      </div>
    </Dialog>
  );
}
