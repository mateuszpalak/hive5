import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Columns2, Eye, Link2, PenLine, Save } from 'lucide-react';
import type { KnowledgeDocType, KnowledgeScope } from '@hive/contracts';
import { ApiError, useSession, useWsEvent } from '@/shell';
import { Button, EmptyState, Field, FullPageSpinner, Input, Kbd, Markdown, Select, Tabs, cn, toast } from '@/ui';
import { useDoc, useSaveDoc } from './api';
import { DocPickerDialog, TagsInput, useSearchParams } from './components';
import { TYPE_LABEL } from './labels';
import { DOC_TYPES, type DocDetail, type ScopeInput } from './types';

type Mode = 'write' | 'preview' | 'split';

/** "org" | "user" | "project:<id>" | "agent:<id>" */
export function scopeKey(scope: KnowledgeScope | ScopeInput): string {
  switch (scope.kind) {
    case 'org':
    case 'user':
      return scope.kind;
    case 'project':
      return `project:${scope.projectId}`;
    case 'agent':
      return `agent:${scope.agentId}`;
  }
}

export function scopeFromKey(key: string): ScopeInput {
  if (key.startsWith('project:')) return { kind: 'project', projectId: key.slice(8) };
  if (key.startsWith('agent:')) return { kind: 'agent', agentId: key.slice(6) };
  return key === 'user' ? { kind: 'user' } : { kind: 'org' };
}

/** /knowledge/new and /knowledge/doc/$docId/edit */
export function DocEditorPage() {
  const { docId } = useParams({ strict: false }) as { docId?: string };
  const detail = useDoc(docId);
  if (docId && detail.isLoading) return <FullPageSpinner />;
  if (docId && (detail.error || !detail.data)) {
    return <EmptyState className="h-full" title="Nie można edytować dokumentu" description={(detail.error as Error | null)?.message ?? 'Dokument nie istnieje.'} />;
  }
  if (detail.data && !detail.data.canEdit) {
    return <EmptyState className="h-full" title="Brak uprawnień" description="Ten dokument jest tylko do odczytu." />;
  }
  return <Editor key={docId ?? 'new'} existing={detail.data} />;
}

function Editor({ existing }: { existing: DocDetail | undefined }) {
  const navigate = useNavigate();
  const params = useSearchParams();
  const { projects, project: currentProject, hasRole } = useSession();
  const save = useSaveDoc();
  const doc = existing?.doc;

  const initialScope = doc
    ? scopeKey(doc.scope)
    : params['scope'] === 'project' && params['projectId']
      ? `project:${params['projectId']}`
      : params['scope'] === 'user'
        ? 'user'
        : params['scope'] === 'org'
          ? 'org'
          : currentProject
            ? `project:${currentProject.id}`
            : 'org';
  const initialType = (doc?.type ?? ((DOC_TYPES as readonly string[]).includes(params['type'] ?? '') ? params['type'] : 'note')) as KnowledgeDocType;

  const [title, setTitle] = useState(doc?.title ?? '');
  const [type, setType] = useState<KnowledgeDocType>(initialType);
  const [scope, setScope] = useState(initialScope);
  const [tags, setTags] = useState<string[]>(doc?.tags ?? []);
  const [body, setBody] = useState(doc?.body ?? '');
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<Mode>('write');
  const [picker, setPicker] = useState(false);
  const [remoteVersion, setRemoteVersion] = useState<number | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const dirty = useMemo(
    () => (!doc ? !!(title.trim() || body.trim()) : title !== doc.title || body !== doc.body || type !== doc.type || scope !== scopeKey(doc.scope) || tags.join(',') !== doc.tags.join(',')),
    [doc, title, body, type, scope, tags],
  );

  // warn before closing the window with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  // someone else saved the doc while we are editing
  useWsEvent('knowledge.doc.changed', ({ doc: changed, change }) => {
    if (!doc || changed.id !== doc.id || save.isPending) return;
    if (change === 'deleted') toast.warning('Ten dokument został usunięty przez kogoś innego');
    else if (changed.version > doc.version) setRemoteVersion(changed.version);
  });

  const scopeInput = scopeFromKey(scope);
  const guidelineAllowed = scopeInput.kind === 'user' || hasRole('admin');
  const typeOptions = DOC_TYPES.filter((t) => t !== 'guideline' || guidelineAllowed || doc?.type === 'guideline');
  const canSave = !!title.trim() && (!!dirty || !doc) && !save.isPending;

  function submit() {
    if (!title.trim()) {
      toast.error('Podaj tytuł dokumentu');
      return;
    }
    save.mutate(
      {
        ...(doc ? { id: doc.id, expectedVersion: doc.version } : {}),
        scope: scopeInput,
        type,
        title: title.trim(),
        body,
        tags,
        links: doc?.links ?? [],
        ...(message.trim() ? { message: message.trim() } : {}),
      },
      {
        onSuccess: (saved) => {
          toast.success(doc ? `Zapisano wersję ${saved.version}` : 'Dokument utworzony');
          void navigate({ to: '/knowledge/doc/$docId', params: { docId: saved.id } as never, replace: !doc });
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'conflict') {
            toast.error('Konflikt wersji', { description: err.message });
            setRemoteVersion((v) => v ?? (doc?.version ?? 0) + 1);
          } else {
            toast.error('Nie udało się zapisać', { description: (err as Error).message });
          }
        },
      },
    );
  }

  // Ctrl/Cmd+S saves
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        submitRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  function insertAtCursor(text: string) {
    const el = textarea.current;
    if (!el) {
      setBody((b) => `${b}${text}`);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? start;
    const next = body.slice(0, start) + text + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  }

  const cancel = () => {
    if (dirty && !window.confirm('Odrzucić niezapisane zmiany?')) return;
    if (doc) void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } as never });
    else void navigate({ to: '/knowledge' });
  };

  const editor = (
    <textarea
      ref={textarea}
      value={body}
      onChange={(e) => setBody(e.target.value)}
      placeholder={'# Nagłówek\n\nTreść w markdown. Linkuj dokumenty przyciskiem „Link do dokumentu”.'}
      spellCheck
      className="h-full min-h-[50dvh] w-full resize-none rounded-lg border border-border bg-surface p-3 font-mono text-sm leading-relaxed text-fg placeholder:text-subtle focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
      aria-label="Treść dokumentu (markdown)"
    />
  );
  const preview = (
    <div className="h-full min-h-[50dvh] overflow-y-auto rounded-lg border border-border bg-surface p-4">
      {body.trim() ? <Markdown className="text-[15px]">{body}</Markdown> : <p className="text-sm text-subtle italic">Nic do podglądu.</p>}
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-2 sm:px-6">
        <Button variant="ghost" size="icon-sm" aria-label="Anuluj" onClick={cancel}>
          <ArrowLeft className="size-4" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate font-semibold">{doc ? 'Edycja dokumentu' : 'Nowy dokument'}</h1>
        <span className="hidden text-xs text-subtle sm:inline">
          <Kbd>Ctrl</Kbd> + <Kbd>S</Kbd>
        </span>
        <Button variant="ghost" onClick={cancel} className="hidden sm:inline-flex">
          Anuluj
        </Button>
        <Button variant="primary" icon={<Save className="size-4" />} loading={save.isPending} disabled={!canSave} onClick={submit}>
          Zapisz
        </Button>
      </header>

      {remoteVersion !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-4 py-2 text-sm sm:px-6">
          <AlertTriangle className="size-4 text-warning" />
          <span className="flex-1">Ktoś zapisał nowszą wersję ({remoteVersion}). Zapis Twoich zmian zostanie odrzucony — skopiuj je i odśwież dokument.</span>
          {doc && (
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } as never })}>
              Otwórz najnowszą
            </Button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Tytuł dokumentu"
            maxLength={300}
            autoFocus={!doc}
            aria-label="Tytuł"
            className="w-full bg-transparent text-2xl font-semibold text-fg outline-none placeholder:text-subtle"
          />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Typ">
              {(p) => (
                <Select {...p} value={type} onChange={(e) => setType(e.target.value as KnowledgeDocType)}>
                  {typeOptions.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABEL[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Zakres"
              help={
                scopeInput.kind === 'user'
                  ? 'Widoczne tylko dla Ciebie (i agentów działających w Twoim imieniu).'
                  : scopeInput.kind === 'agent'
                    ? 'Pamięć agenta.'
                    : 'Widoczne dla całego zespołu i agentów.'
              }
            >
              {(p) => (
                <Select {...p} value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="org">Organizacja</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={`project:${pr.id}`}>
                      Projekt: {pr.name}
                    </option>
                  ))}
                  <option value="user">Prywatne (tylko ja)</option>
                  {scope.startsWith('agent:') && <option value={scope}>Pamięć agenta</option>}
                </Select>
              )}
            </Field>
            <Field label="Tagi">{(p) => <TagsInput id={p.id} value={tags} onChange={setTags} />}</Field>
          </div>
          {type === 'guideline' && scopeInput.kind !== 'user' && (
            <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">Zasady {scopeInput.kind === 'project' ? 'projektu' : 'organizacji'} są automatycznie dołączane do instrukcji agentów.</p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              variant="pill"
              items={[
                { id: 'write', label: 'Edycja', icon: <PenLine /> },
                { id: 'preview', label: 'Podgląd', icon: <Eye /> },
                { id: 'split', label: 'Obok siebie', icon: <Columns2 /> },
              ]}
              value={mode}
              onChange={setMode}
              className="[&>button:last-child]:hidden lg:[&>button:last-child]:flex"
            />
            <div className="flex-1" />
            <Button size="sm" variant="outline" icon={<Link2 className="size-4" />} onClick={() => setPicker(true)}>
              Link do dokumentu
            </Button>
          </div>
          <div className={cn('grid min-h-0 gap-4', mode === 'split' && 'lg:grid-cols-2')}>
            {(mode === 'write' || mode === 'split') && editor}
            {(mode === 'preview' || mode === 'split') && preview}
          </div>
          {doc && (
            <Field label="Opis zmiany (opcjonalnie)">
              {(p) => <Input {...p} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="np. doprecyzowane kryteria akceptacji" maxLength={500} />}
            </Field>
          )}
        </div>
      </div>
      <DocPickerDialog
        open={picker}
        onClose={() => setPicker(false)}
        {...(doc ? { excludeId: doc.id } : {})}
        onPick={(d) => insertAtCursor(`[${d.title.replace(/[[\]]/g, '')}](/knowledge/doc/${d.id})`)}
      />
    </div>
  );
}
