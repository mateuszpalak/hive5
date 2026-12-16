import { useEffect, useState } from 'react';
import { Brain, Check, Pencil, Trash2, User } from 'lucide-react';
import { Badge, Button, ConfirmDialog, Dialog, ListEmpty, SearchField, Spinner, Textarea, shortcutTooltip, toast } from '@/ui';
import { useMemories, useMemoryMutations } from './api';
import { TagsInput } from './components';
import { KnowledgeTabPage } from './TabPage';
import { tabsMessages } from './tabs.messages';
import { formatDateTime, timeAgo } from './labels';
import { SearchModeNote } from './semantic';
import type { MemoryItem } from './types';
import { knowledgeMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t } = knowledgeMessages;
const { t: tt } = tabsMessages;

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
        onError: (err) => toast.error(t('couldNotSave'), { description: errorMessage(err) }),
      },
    );
  };

  return (
    <KnowledgeTabPage
      section="memory"
      title={t('myMemory')}
      description={t('yourAgreementsAndPreferencesAgents')}
      aside={
        <Badge tone="tag">
          <User className="size-3" aria-hidden /> {tt('onlyYou')}
        </Badge>
      }
    >
      <form
        className="flex flex-col gap-2 rounded-xl border border-line-strong bg-panel p-3 transition-[border-color,box-shadow] focus-within:border-honey focus-within:shadow-ring-honey"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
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
          className="min-h-10 resize-y rounded-none border-0 bg-transparent px-0 py-0 focus:shadow-none"
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-48">
            <TagsInput value={tags} onChange={setTags} />
          </div>
          <Button type="submit" variant="primary" icon={<Brain className="size-4" />} loading={add.isPending} disabled={!content.trim()} title={shortcutTooltip(t('remember'), 'mod+enter')}>
            {t('remember')}
          </Button>
        </div>
      </form>
      <div className="space-y-1.5">
        <SearchField value={q} onChange={setQ} placeholder={t('searchMemoryPlaceholder')} label={t('searchMemory')} hint={t('searchMemoryWordsOrMeaning')} />
        {debounced && memories.data && (
          <p className="text-xs text-muted">
            <SearchModeNote mode={memories.data.mode} fallback={memories.data.fallback} />
          </p>
        )}
      </div>
      {memories.isLoading ? (
        <Spinner className="mx-auto my-8 size-5" />
      ) : (memories.data?.memories.length ?? 0) === 0 ? (
        <ListEmpty icon={<Brain />}>{debounced ? t('nothingFoundTryOtherWords') : t('addFactsPreferencesAndDecisions')}</ListEmpty>
      ) : (
        <ul role="list" aria-label={t('myMemory')} className="border-t border-line">
          {memories.data!.memories.map((m) => (
            <MemoryRow key={m.id} memory={m} onEdit={() => setEditing(m)} onDelete={() => setDeleting(m)} />
          ))}
        </ul>
      )}
      {(memories.data?.memories.length ?? 0) > 0 && <p className="text-small text-muted">{tt('rememberFromClaudeCode')}</p>}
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
            onError: (err) => toast.error(t('couldNotDelete'), { description: errorMessage(err) }),
          })
        }
      />
    </KnowledgeTabPage>
  );
}

function MemoryRow({ memory, onEdit, onDelete }: { memory: MemoryItem; onEdit: () => void; onDelete: () => void }) {
  return (
    <li className="group flex items-start gap-3 border-b border-line py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm leading-normal whitespace-pre-wrap break-words">{memory.content}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-small text-subtle" title={formatDateTime(memory.createdAt)}>
            {timeAgo(memory.createdAt)}
          </span>
          {memory.tags.map((tag) => (
            <Badge key={tag} tone="tag">
              {tag}
            </Badge>
          ))}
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
