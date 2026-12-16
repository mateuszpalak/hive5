import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { AlertTriangle, Columns2, Eye, Link2, PenLine } from 'lucide-react';
import type { KnowledgeDocType, KnowledgeScope } from '@hive/contracts';
import { ApiError, useLeaveGuard, useMediaQuery, useSession, useWsEvent } from '@/shell';
import { Button, EmptyState, Field, FullPageSpinner, Input, Markdown, Tabs, cn, toast } from '@/ui';
import { useDoc, useSaveDoc } from './api';
import { DocPickerDialog, useSearchParams } from './components';
import { DocEditorBar } from './DocEditorBar';
import { DocFields } from './DocEditorFields';
import { DOC_TYPES, type DocDetail, type ScopeInput } from './types';
import { knowledgeMessages } from './messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t: tr } = knowledgeMessages;

type Mode = 'write' | 'preview' | 'split';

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

export function DocEditorPage() {
  const { docId } = useParams({ strict: false }) as { docId?: string };
  const detail = useDoc(docId);
  if (docId && detail.isLoading) return <FullPageSpinner />;
  if (docId && (detail.error || !detail.data)) {
    return <EmptyState className="h-full" title={tr('cannotEditTheDocument')} description={optionalErrorMessage(detail.error) ?? tr('theDocumentDoesNotExist')} />;
  }
  if (detail.data && !detail.data.canEdit) {
    return <EmptyState className="h-full" title={tr('noPermission')} description={tr('thisDocumentIsReadOnly')} />;
  }
  return <Editor key={docId ?? 'new'} existing={detail.data} />;
}

function Editor({ existing }: { existing: DocDetail | undefined }) {
  const navigate = useNavigate();
  const params = useSearchParams();
  const { project: currentProject, hasRole } = useSession();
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
  const wide = useMediaQuery('(min-width: 64rem)');
  const shown: Mode = mode === 'split' && !wide ? 'write' : mode;
  const [picker, setPicker] = useState(false);
  const [remoteVersion, setRemoteVersion] = useState<number | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const dirty = useMemo(
    () => (!doc ? !!(title.trim() || body.trim()) : title !== doc.title || body !== doc.body || type !== doc.type || scope !== scopeKey(doc.scope) || tags.join(',') !== doc.tags.join(',')),
    [doc, title, body, type, scope, tags],
  );

  const guard = useLeaveGuard(dirty);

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
            toast.error(tr('couldNotSave'), { description: errorMessage(err) });
          }
        },
      },
    );
  }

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
      className="h-full min-h-[50dvh] w-full resize-none rounded-sm border border-line-strong bg-panel px-3.5 py-3 font-mono text-xs leading-[1.7] text-ink placeholder:text-subtle focus:border-honey focus:shadow-ring-honey focus:outline-none"
      aria-label={tr('documentContentMarkdown')}
    />
  );
  const preview = (
    <div className="h-full min-h-[50dvh] overflow-y-auto rounded-sm border border-line px-[18px] py-3.5">
      {body.trim() ? (
        <Markdown className="text-sm [&_h2]:mt-4 [&_h2]:text-[15px] [&_p]:leading-relaxed [&_p]:text-muted">{body}</Markdown>
      ) : (
        <p className="text-sm text-subtle italic">{tr('nothingToPreview')}</p>
      )}
    </div>
  );
  const modes = [
    { id: 'write' as const, label: tr('edit'), icon: <PenLine /> },
    { id: 'preview' as const, label: tr('preview'), icon: <Eye /> },
    ...(wide ? [{ id: 'split' as const, label: tr('sideBySide'), icon: <Columns2 /> }] : []),
  ];

  return (
    <div className="flex h-full flex-col">
      <DocEditorBar scope={scopeInput} editing={!!doc} saving={save.isPending} canSave={canSave} onCancel={cancel} onSave={submit} />

      {remoteVersion !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-1.5 text-sm sm:px-10">
          <AlertTriangle className="size-4 shrink-0 text-muted" />
          <span className="flex-1">{tr('someoneSavedANewerVersion', { remoteVersion })}</span>
          {doc && (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } as never })}>
              {tr('openTheLatest')}
            </Button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full w-full flex-col gap-3.5 px-4 py-5 sm:px-10">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={tr('documentTitle')}
            maxLength={300}
            autoFocus={!doc}
            aria-label={tr('title')}
            className="w-full border-b border-line bg-transparent pb-2 text-2xl font-semibold tracking-tight text-ink outline-none placeholder:text-subtle focus-visible:border-honey sm:text-[28px] sm:leading-9"
          />
          <DocFields
            type={type}
            onType={setType}
            typeOptions={typeOptions}
            scope={scope}
            scopeInput={scopeInput}
            onScope={setScope}
            tags={tags}
            onTags={setTags}
            toolbar={
              <>
                <Button variant="ghost" icon={<Link2 className="size-4" />} onClick={() => setPicker(true)} aria-label={tr('linkToADocument')} title={tr('linkToADocument')}>
                  <span className="hidden sm:inline">{tr('linkToADocument')}</span>
                </Button>
                <Tabs variant="segmented" items={modes} value={shown} onChange={setMode} />
              </>
            }
          />
          <div className={cn('grid min-h-0 flex-1 gap-3.5', shown === 'split' && 'grid-cols-2')}>
            {(shown === 'write' || shown === 'split') && editor}
            {(shown === 'preview' || shown === 'split') && preview}
          </div>
          {doc && (
            <Field label={tr('changeDescriptionOptional')} className="w-full max-w-[480px]">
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
