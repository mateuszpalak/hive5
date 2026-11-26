import { useEffect, useState } from 'react';
import { Brain, Check, Pencil, Search, Trash2, X } from 'lucide-react';
import { Button, Card, ConfirmDialog, EmptyState, Input, Spinner, Textarea, toast } from '@/ui';
import { useMemories, useMemoryMutations } from './api';
import { KnowledgeHeader, TagList, TagsInput } from './components';
import { formatDateTime, timeAgo } from './labels';
import { SearchModeNote } from './semantic';
import type { MemoryItem } from './types';

/** /knowledge/memory — "Moja pamięć": personal facts agents acting for me know about. */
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
  const [deleting, setDeleting] = useState<MemoryItem | null>(null);

  const submit = () => {
    if (!content.trim()) return;
    add.mutate(
      { content: content.trim(), tags },
      {
        onSuccess: () => {
          setContent('');
          setTags([]);
          toast.success('Zapamiętano');
        },
        onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
      },
    );
  };

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader section="memory" title="Moja pamięć" description="Twoje ustalenia i preferencje — znają je agenci działający w Twoim imieniu." />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          <Card className="p-4">
            <form
              className="space-y-3"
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
                placeholder="Co zapamiętać? np. „Wolę krótkie odpowiedzi po polsku” albo „Deploy tylko po akceptacji Ani”."
                aria-label="Nowy wpis pamięci"
                maxLength={20000}
              />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="flex-1">
                  <TagsInput value={tags} onChange={setTags} />
                </div>
                <Button type="submit" variant="primary" icon={<Brain className="size-4" />} loading={add.isPending} disabled={!content.trim()}>
                  Zapamiętaj
                </Button>
              </div>
            </form>
          </Card>

          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Przeszukaj pamięć… (słowa albo znaczenie)" className="pl-8" aria-label="Przeszukaj pamięć" />
          </div>
          {debounced && memories.data && (
            <p className="text-xs text-muted">
              <SearchModeNote mode={memories.data.mode} fallback={memories.data.fallback} />
            </p>
          )}

          {memories.isLoading ? (
            <Spinner className="mx-auto my-8 size-5" />
          ) : (memories.data?.memories.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Brain />}
              title={debounced ? 'Nic nie znaleziono' : 'Pamięć jest pusta'}
              description={debounced ? 'Spróbuj innych słów.' : 'Dodaj fakty, preferencje i decyzje. Możesz też zapisywać je z Claude Code przez narzędzie MCP „remember”.'}
            />
          ) : (
            <ul className="space-y-2">
              {memories.data!.memories.map((m) => (
                <MemoryRow key={m.id} memory={m} saving={update.isPending} onSave={(next) => update.mutateAsync({ id: m.id, ...next })} onDelete={() => setDeleting(m)} />
              ))}
            </ul>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        danger
        title="Zapomnieć ten wpis?"
        description={deleting?.content.slice(0, 200)}
        confirmLabel="Usuń"
        loading={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => setDeleting(null),
            onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}

function MemoryRow({ memory, onSave, onDelete, saving }: { memory: MemoryItem; onSave: (v: { content: string; tags: string[] }) => Promise<unknown>; onDelete: () => void; saving: boolean }) {
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState(memory.content);
  const [tags, setTags] = useState(memory.tags);
  useEffect(() => {
    if (!editing) {
      setContent(memory.content);
      setTags(memory.tags);
    }
  }, [memory, editing]);

  return (
    <li className="group rounded-xl border border-border bg-surface p-3">
      {editing ? (
        <div className="space-y-2">
          <Textarea value={content} onChange={(e) => setContent(e.target.value)} aria-label="Treść wpisu" autoFocus />
          <TagsInput value={tags} onChange={setTags} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => setEditing(false)}>
              Anuluj
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Check className="size-4" />}
              loading={saving}
              disabled={!content.trim()}
              onClick={() =>
                void onSave({ content: content.trim(), tags })
                  .then(() => setEditing(false))
                  .catch((err: Error) => toast.error('Nie udało się zapisać', { description: err.message }))
              }
            >
              Zapisz
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-sm whitespace-pre-wrap break-words">{memory.content}</p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-subtle">
              <span title={formatDateTime(memory.createdAt)}>{timeAgo(memory.createdAt)}</span>
              <TagList tags={memory.tags} />
            </div>
          </div>
          <div className="flex shrink-0 gap-0.5 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
            <Button size="icon-sm" variant="ghost" aria-label="Edytuj" onClick={() => setEditing(true)}>
              <Pencil className="size-4" />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Usuń" onClick={onDelete}>
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
