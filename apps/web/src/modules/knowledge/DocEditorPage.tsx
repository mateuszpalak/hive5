import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { AlertTriangle, Columns2, Eye, Info, Link2, PenLine, Save } from 'lucide-react';
import type { KnowledgeDocType, KnowledgeScope } from '@hive/contracts';
import { ApiError, useLeaveGuard, useSession, useWsEvent } from '@/shell';
import { Button, EmptyState, Field, FormHeader, FullPageSpinner, Input, Markdown, Select, cn, pillClass, toast } from '@/ui';
import { useDoc, useSaveDoc } from './api';
import { DocPickerDialog, TagsInput, useSearchParams } from './components';
import { TYPE_LABEL } from './labels';
import { DOC_TYPES, type DocDetail, type ScopeInput } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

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
    return <EmptyState className="h-full" title={tr('cannotEditTheDocument')} description={(detail.error as Error | null)?.message ?? tr('theDocumentDoesNotExist')} />;
  }
  if (detail.data && !detail.data.canEdit) {
    return <EmptyState className="h-full" title={tr('noPermission')} description={tr('thisDocumentIsReadOnly')} />;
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

  // leaving with unsaved changes asks first (D63)
  const guard = useLeaveGuard(dirty);

  // someone else saved the doc while we are editing
  useWsEvent('knowledge.doc.changed', ({ doc: changed, change }) => {
    if (!doc || changed.id !== doc.id || save.isPending) return;
    if (change === 'deleted') toast.warning(tr('someoneElseDeletedThisDocument'));
    else if (changed.version > doc.version) setRemoteVersion(changed.version);
  });

  const scopeInput = scopeFromKey(scope);
  const guidelineAllowed = scopeInput.kind === 'user' || hasRole('admin');
  const typeOptions = DOC_TYPES.filter((t) => t !== 'guideline' || guidelineAllowed || doc?.type === 'guideline');
  const canSave = !!title.trim() && (!!dirty || !doc) && !save.isPending;

  function submit() {
    if (!title.trim()) {
      toast.error(tr('enterTheDocumentTitle'));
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
          toast.success(doc ? tr('versionSaved', { version: saved.version }) : tr('documentCreated'));
          guard.allowLeave();
          void navigate({ to: '/knowledge/doc/$docId', params: { docId: saved.id } as never, replace: !doc });
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'conflict') {
            toast.error(tr('versionConflict'), { description: err.message });
            setRemoteVersion((v) => v ?? (doc?.version ?? 0) + 1);
          } else {
            toast.error(tr('couldNotSave'), { description: (err as Error).message });
          }
        },
      },
    );
  }

  // Ctrl/Cmd+S saves (listed in the shortcuts help and the Save button's tooltip, D63)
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
    if (doc) void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } as never });
    else void navigate({ to: '/knowledge' });
  };

  const editor = (
    <textarea
      ref={textarea}
      value={body}
      onChange={(e) => setBody(e.target.value)}
      placeholder={tr('bodyPlaceholder')}
      spellCheck
      className="h-full min-h-[50dvh] w-full resize-none rounded-lg border border-border bg-surface p-3 font-mono text-sm leading-relaxed text-fg placeholder:text-subtle focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
      aria-label={tr('documentContentMarkdown')}
    />
  );
  const preview = (
    <div className="h-full min-h-[50dvh] overflow-y-auto rounded-lg border border-border bg-surface p-4">
      {body.trim() ? <Markdown className="text-[15px]">{body}</Markdown> : <p className="text-sm text-subtle italic">{tr('nothingToPreview')}</p>}
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      <FormHeader
        title={doc ? tr('editDocument') : tr('newDocument')}
        onCancel={cancel}
        primary={{ label: doc ? tr('save') : tr('createDocument'), icon: <Save className="size-4" />, loading: save.isPending, disabled: !canSave, onClick: submit, shortcut: 'mod+s' }}
      />

      {remoteVersion !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-border-faint px-4 py-1.5 text-sm sm:px-6">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          <span className="flex-1">{tr('someoneSavedANewerVersion', { remoteVersion })}</span>
          {doc && (
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } as never })}>
              {tr('openTheLatest')}
            </Button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={tr('documentTitle')}
            maxLength={300}
            autoFocus={!doc}
            aria-label={tr('title')}
            className="w-full bg-transparent text-2xl font-semibold text-fg outline-none placeholder:text-subtle"
          />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={tr('type')}>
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
            <Field label={tr('scope')} help={scopeInput.kind === 'user' ? tr('visibleOnlyToYouAnd') : scopeInput.kind === 'agent' ? tr('agentMemory') : tr('visibleToTheWholeTeam')}>
              {(p) => (
                <Select {...p} value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="org">{tr('organization')}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={`project:${pr.id}`}>
                      {tr('project2', { name: pr.name })}
                    </option>
                  ))}
                  <option value="user">{tr('privateOnlyMe')}</option>
                  {scope.startsWith('agent:') && <option value={scope}>{tr('agentMemory2')}</option>}
                </Select>
              )}
            </Field>
            <Field label={tr('tags')}>{(p) => <TagsInput id={p.id} value={tags} onChange={setTags} />}</Field>
          </div>
          {type === 'guideline' && scopeInput.kind !== 'user' && (
            <p className="flex items-start gap-2 text-sm text-muted">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              {scopeInput.kind === 'project' ? tr('projectRulesAdded') : tr('orgRulesAdded')}
            </p>
          )}

          {/* the editor's own toolbar (DESIGN.md "Editors that are tools"): one quiet row of compact controls; Save stays the
              rightmost primary in the header, its shortcut in the tooltip */}
          <div data-editor-toolbar className="@container flex items-center gap-2 border-b border-border-faint pb-2">
            <ModeSwitch
              value={mode}
              onChange={setMode}
              items={[
                { id: 'write', label: tr('edit'), icon: <PenLine /> },
                { id: 'preview', label: tr('preview'), icon: <Eye /> },
                { id: 'split', label: tr('sideBySide'), icon: <Columns2 />, className: 'hidden lg:inline-flex' },
              ]}
            />
            <Button size="sm" variant="ghost" className="ml-auto" icon={<Link2 className="size-4" />} onClick={() => setPicker(true)} aria-label={tr('linkToADocument')} title={tr('linkToADocument')}>
              <span className="hidden @md:inline">{tr('linkToADocument')}</span>
            </Button>
          </div>
          <div className={cn('grid min-h-0 gap-4', mode === 'split' && 'lg:grid-cols-2')}>
            {(mode === 'write' || mode === 'split') && editor}
            {(mode === 'preview' || mode === 'split') && preview}
          </div>
          {doc && (
            <Field label={tr('changeDescriptionOptional')}>
              {(p) => <Input {...p} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={tr('eGClarifiedTheAcceptance')} maxLength={500} />}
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
      {guard.dialog}
    </div>
  );
}

/**
 * The write / preview / side-by-side switch: the app's pill (`pillClass`) at the compact toolbar height
 * (`h-control-sm`, 40 px on touch), one tab stop with ←/→ like `Tabs`.
 */
function ModeSwitch({ items, value, onChange }: { items: { id: Mode; label: string; icon: ReactNode; className?: string }[]; value: Mode; onChange: (m: Mode) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div role="tablist" className="flex gap-1">
      {items.map((it, i) => {
        const selected = it.id === value;
        return (
          <button
            key={it.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(it.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
              refs.current[next]?.focus();
              onChange(items[next]!.id);
            }}
            className={cn(pillClass(selected), 'h-control-sm px-2 text-xs', it.className)}
          >
            {it.icon}
            {it.label}
          </button>
        );
      })}
    </div>
  );
}
