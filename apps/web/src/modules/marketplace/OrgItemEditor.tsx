import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Columns2, Eye, PenLine, Plus, Save, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, FullPageSpinner, Input, Markdown, Select, Tabs, Textarea, cn, toast } from '@/ui';
import { useDeleteOrgItem, useNewOrgItemVersion, useOrgItem, usePublishOrgItem, useSaveOrgItem } from './api';
import { ItemIcon } from './components';
import { GUIDELINE_TEMPLATE, isEditableKind, KIND_META, SKILL_TEMPLATE, slugify, type EditableKind } from './lib';
import type { OrgItemEditable, OrgItemInput } from './types';

type Mode = 'write' | 'preview' | 'split';

export interface EditorState {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  category: string;
  tags: string;
  icon: string;
  appliesTo: string;
  content: string;
}

export function initialEditorState(kind: EditableKind, item?: OrgItemEditable): EditorState {
  if (item) {
    const appliesTo = ((item.manifest['guideline'] as { appliesTo?: string[] } | undefined)?.appliesTo ?? []).join(', ');
    return {
      name: item.name,
      slug: item.slug,
      slugTouched: true,
      description: item.description,
      category: item.category,
      tags: item.tags.join(', '),
      icon: item.icon ?? '',
      appliesTo,
      content: item.content,
    };
  }
  return {
    name: '',
    slug: '',
    slugTouched: false,
    description: '',
    category: kind === 'skill' ? 'engineering' : 'guidelines',
    tags: '',
    icon: '',
    appliesTo: '',
    content: kind === 'skill' ? SKILL_TEMPLATE : GUIDELINE_TEMPLATE,
  };
}

const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Validation shared by the form (mirrors the server rules; the server is the source of truth). */
export function validateEditor(kind: EditableKind, s: EditorState): Partial<Record<keyof EditorState, string>> {
  const errors: Partial<Record<keyof EditorState, string>> = {};
  if (!s.name.trim()) errors.name = 'Podaj nazwę';
  const slug = s.slugTouched ? s.slug : slugify(s.name);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) errors.slug = 'Małe litery, cyfry i myślniki';
  if (kind === 'skill' && !s.description.trim()) errors.description = 'Opis jest wymagany — agent na jego podstawie decyduje, kiedy użyć skilla';
  if (s.description.length > 1024 && kind === 'skill') errors.description = 'Maksymalnie 1024 znaki';
  if (!s.content.trim()) errors.content = 'Treść nie może być pusta';
  return errors;
}

export function toInput(kind: EditableKind, s: EditorState): OrgItemInput {
  return {
    name: s.name.trim(),
    description: s.description.trim(),
    category: s.category.trim() || 'general',
    tags: splitList(s.tags),
    icon: s.icon.trim() || null,
    content: s.content,
    ...(kind === 'guideline' ? { guideline: { appliesTo: splitList(s.appliesTo) } } : {}),
  };
}

/** /marketplace/create/$kind */
export function CreateOrgItemPage() {
  const { kind } = useParams({ strict: false }) as { kind: string };
  if (!isEditableKind(kind)) return <EmptyState className="h-full" title="Ten rodzaj elementu nie ma jeszcze edytora" />;
  return <Editor key={`new-${kind}`} kind={kind} />;
}

/** /marketplace/edit/$id */
export function EditOrgItemPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useOrgItem(id);
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) return <EmptyState className="h-full" icon={<TriangleAlert />} title="Nie znaleziono elementu" description={(q.error as Error | null)?.message} />;
  if (!isEditableKind(q.data.kind)) return <EmptyState className="h-full" title="Ten rodzaj elementu nie ma jeszcze edytora" />;
  return <Editor key={`${q.data.id}-${q.data.updatedAt}`} kind={q.data.kind} item={q.data} />;
}

function Editor({ kind, item }: { kind: EditableKind; item?: OrgItemEditable }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const [state, setState] = useState<EditorState>(() => initialEditorState(kind, item));
  const [mode, setMode] = useState<Mode>('split');
  const [showErrors, setShowErrors] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const save = useSaveOrgItem();
  const publish = usePublishOrgItem();
  const newVersion = useNewOrgItemVersion();
  const del = useDeleteOrgItem();

  const readOnly = item?.status === 'published';
  const canEdit = !item || item.createdBy === user.id || hasRole('admin');
  const slug = state.slugTouched ? state.slug : slugify(state.name);
  const errors = useMemo(() => validateEditor(kind, state), [kind, state]);
  const valid = Object.keys(errors).length === 0;
  const dirty = useMemo(() => JSON.stringify(state) !== JSON.stringify(initialEditorState(kind, item)), [state, kind, item]);
  const set = <K extends keyof EditorState>(key: K, value: EditorState[K]) => setState((s) => ({ ...s, [key]: value }));
  const meta = KIND_META[kind];

  const persist = async (): Promise<OrgItemEditable | null> => {
    setShowErrors(true);
    if (!valid) {
      toast.error('Popraw błędy w formularzu');
      return null;
    }
    try {
      const saved = await save.mutateAsync({ ...(item ? { id: item.id } : { slug }), kind, data: toInput(kind, state) });
      return saved;
    } catch (err) {
      toast.error('Nie udało się zapisać', { description: (err as Error).message });
      return null;
    }
  };

  const onSave = async () => {
    const saved = await persist();
    if (!saved) return;
    toast.success('Zapisano szkic', { description: `${saved.slug}@${saved.version}` });
    if (!item) void navigate({ to: '/marketplace/edit/$id', params: { id: saved.id }, replace: true });
  };

  const onPublish = async () => {
    const saved = dirty || !item ? await persist() : item;
    if (!saved) return;
    try {
      const published = await publish.mutateAsync({ id: saved.id, notes });
      toast.success('Opublikowano w marketplace organizacji', { description: `${published.name} ${published.version} — administrator może go teraz zainstalować.` });
      setPublishOpen(false);
      void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind, slug: published.slug } });
    } catch (err) {
      toast.error('Nie udało się opublikować', { description: (err as Error).message });
    }
  };

  const preview = (
    <div className="min-h-64 rounded-lg border border-border bg-surface p-4">
      {kind === 'skill' && state.description && (
        <div className="mb-4 rounded-lg border border-accent/30 bg-accent-soft/40 p-3 text-sm">
          <p className="text-xs font-semibold text-muted uppercase">Kiedy agent używa tego skilla</p>
          <p className="mt-1">{state.description}</p>
        </div>
      )}
      {state.content.trim() ? <Markdown>{state.content}</Markdown> : <p className="text-sm text-subtle">Podgląd pojawi się tutaj.</p>}
    </div>
  );

  const editor = (
    <Textarea
      aria-label="Treść (Markdown)"
      className="min-h-[50vh] font-mono text-[13px]"
      value={state.content}
      readOnly={readOnly || !canEdit}
      onChange={(e) => set('content', e.target.value)}
      spellCheck
    />
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 sm:py-6">
      <Link to="/marketplace" search={{ tab: 'mine' }} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" />
        Moje elementy
      </Link>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <ItemIcon kind={kind} icon={state.icon || null} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{item ? state.name || item.name : kind === 'skill' ? 'Nowy skill' : 'Nowe zasady'}</h1>
          <p className="text-xs text-muted">
            {meta.label} · <span className="font-mono">{slug || '…'}</span>
            {item && <> · wersja <span className="font-mono">{item.version}</span></>}
          </p>
        </div>
        {item && <Badge tone={item.status === 'draft' ? 'info' : 'success'}>{item.status === 'draft' ? 'Szkic' : 'Opublikowany'}</Badge>}
        {readOnly ? (
          canEdit && (
            <Button
              variant="primary"
              icon={<Plus className="size-4" />}
              loading={newVersion.isPending}
              onClick={() =>
                newVersion.mutate(
                  { kind, slug: item!.slug, bump: 'minor' },
                  {
                    onSuccess: (draft) => void navigate({ to: '/marketplace/edit/$id', params: { id: draft.id } }),
                    onError: (err) => toast.error('Nie udało się utworzyć wersji', { description: (err as Error).message }),
                  },
                )
              }
            >
              Nowa wersja
            </Button>
          )
        ) : (
          canEdit && (
            <div className="flex flex-wrap gap-2">
              {item && (
                <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setDeleteOpen(true)} aria-label="Usuń szkic">
                  <span className="hidden sm:inline">Usuń szkic</span>
                </Button>
              )}
              <Button variant="outline" icon={<Save className="size-4" />} onClick={() => void onSave()} loading={save.isPending && !publishOpen} disabled={!!item && !dirty}>
                Zapisz szkic
              </Button>
              <Button
                variant="primary"
                icon={<Upload className="size-4" />}
                onClick={() => {
                  setShowErrors(true);
                  if (valid) setPublishOpen(true);
                  else toast.error('Popraw błędy w formularzu');
                }}
              >
                Publikuj do marketplace organizacji
              </Button>
            </div>
          )
        )}
      </div>

      {readOnly && <p className="mb-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted">Opublikowana wersja jest niezmienna. Aby wprowadzić zmiany, utwórz nową wersję.</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <fieldset disabled={readOnly || !canEdit} className="space-y-4">
          <Field label="Nazwa" error={showErrors ? errors.name : undefined}>
            {(p) => <Input {...p} value={state.name} onChange={(e) => set('name', e.target.value)} placeholder={kind === 'skill' ? 'np. Recenzja migracji SQL' : 'np. Zasady: Kotlin'} />}
          </Field>
          <Field label="Slug" help={item ? 'Slug nie zmienia się po utworzeniu.' : 'Identyfikator używany przez agentów i zależności.'} error={showErrors ? errors.slug : undefined}>
            {(p) => (
              <Input
                {...p}
                className="font-mono"
                value={slug}
                disabled={!!item}
                onChange={(e) => setState((s) => ({ ...s, slug: e.target.value.toLowerCase(), slugTouched: true }))}
              />
            )}
          </Field>
          <Field
            label={kind === 'skill' ? 'Opis — kiedy używać' : 'Opis'}
            help={kind === 'skill' ? 'Trafia do frontmattera SKILL.md (description). Agent czyta go, aby zdecydować, czy sięgnąć po skill.' : undefined}
            error={showErrors ? errors.description : undefined}
          >
            {(p) => <Textarea {...p} rows={4} value={state.description} onChange={(e) => set('description', e.target.value)} />}
          </Field>
          <div className="grid grid-cols-[1fr_5rem] gap-3">
            <Field label="Kategoria">
              {(p) => (
                <Select {...p} value={state.category} onChange={(e) => set('category', e.target.value)}>
                  {['engineering', 'product', 'quality', 'security', 'team', 'guidelines', 'general'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Ikona">{(p) => <Input {...p} value={state.icon} maxLength={8} placeholder="🧩" onChange={(e) => set('icon', e.target.value)} />}</Field>
          </div>
          <Field label="Tagi" help="Oddzielone przecinkami">
            {(p) => <Input {...p} value={state.tags} onChange={(e) => set('tags', e.target.value)} placeholder="review, sql" />}
          </Field>
          {kind === 'guideline' && (
            <Field label="Dotyczy" help="Języki lub obszary, np. typescript, git, all">
              {(p) => <Input {...p} value={state.appliesTo} onChange={(e) => set('appliesTo', e.target.value)} />}
            </Field>
          )}
        </fieldset>

        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{kind === 'skill' ? 'SKILL.md' : 'GUIDELINE.md'}</span>
            <Tabs
              className="ml-auto"
              variant="pill"
              value={mode}
              onChange={setMode}
              items={[
                { id: 'write', label: 'Edycja', icon: <PenLine /> },
                { id: 'preview', label: 'Podgląd', icon: <Eye /> },
                { id: 'split', label: 'Obok', icon: <Columns2 /> },
              ]}
            />
          </div>
          {showErrors && errors.content && <p className="text-xs text-danger">{errors.content}</p>}
          <div className={cn('grid gap-3', mode === 'split' && 'xl:grid-cols-2')}>
            {mode !== 'preview' && editor}
            {mode !== 'write' && <div className={cn(mode === 'split' && 'hidden xl:block')}>{preview}</div>}
          </div>
          {kind === 'skill' && <p className="text-xs text-muted">Frontmatter (name, description) jest generowany automatycznie z pól formularza.</p>}
        </div>
      </div>

      <Dialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        title="Publikuj do marketplace organizacji"
        description={`Wersja ${item?.version ?? '0.1.0'} stanie się niezmienna i widoczna dla całej organizacji.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPublishOpen(false)}>
              Anuluj
            </Button>
            <Button variant="primary" icon={<Upload className="size-4" />} loading={publish.isPending || save.isPending} onClick={() => void onPublish()} data-autofocus>
              Publikuj
            </Button>
          </>
        }
      >
        <Field label="Co się zmieniło (changelog)" help="Widoczne w zakładce „Zmiany” i przy aktualizacji.">
          {(p) => <Textarea {...p} rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={item && item.version !== '0.1.0' ? 'np. Dodano sekcję o migracjach' : 'Pierwsza wersja'} />}
        </Field>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        danger
        title="Usunąć szkic?"
        description="Opublikowane wersje zostaną zachowane."
        confirmLabel="Usuń"
        loading={del.isPending}
        onConfirm={() =>
          item &&
          del.mutate(
            { id: item.id },
            {
              onSuccess: () => {
                toast.success('Usunięto szkic');
                void navigate({ to: '/marketplace', search: { tab: 'mine' } });
              },
              onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
            },
          )
        }
      />
    </div>
  );
}
