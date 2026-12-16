import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, FileQuestion, Plus, Save, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { FormBar, useBreadcrumbTail, useLeaveGuard, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, PageHeader, toast } from '@/ui';
import { useDeleteOrgItem, useNewOrgItemVersion, useOrgItem, usePublishOrgItem, useSaveOrgItem } from './api';
import { ContentPane, MetaFields, PublishDialog, type EditorMode } from './EditorParts';
import { channelTemplateCanvas, guidelineTemplate, isCatalogKind, isEditableKind, KIND_META, skillTemplate, slugify, type EditableKind } from './lib';
import type { OrgItemEditable, OrgItemInput } from './types';
import { marketplaceMessages } from './messages';
import { browseMessages } from './browse.messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t: tr } = marketplaceMessages;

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
  tpl: TemplateFields;
}

export interface TemplateFields {
  type: NonNullable<OrgItemInput['channelTemplate']>['type'];
  visibility: 'public' | 'private';
  namePattern: string;
  topic: string;
  variables: string;
  agents: string;
  workflows: string;
  automations: string;
  ttlDays: string;
  canvasTitle: string;
}

const EMPTY_TPL: TemplateFields = {
  type: 'custom',
  visibility: 'public',
  namePattern: '{{name}}',
  topic: '',
  variables: '',
  agents: '',
  workflows: '',
  automations: '',
  ttlDays: '',
  canvasTitle: '{{name}}',
};

type TemplateVariableInput = NonNullable<OrgItemInput['channelTemplate']>['variables'][number];

export function parseVariableLines(text: string): { variables: TemplateVariableInput[]; invalid: number[] } {
  const variables: TemplateVariableInput[] = [];
  const invalid: number[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)$/.exec(line);
    if (!m) {
      invalid.push(i + 1);
      return;
    }
    let rest = m[2]!;
    let def: string | undefined;
    const eq = rest.indexOf(' = ');
    if (eq >= 0) {
      def = rest.slice(eq + 3).trim();
      rest = rest.slice(0, eq);
    }
    const required = /\s*\*$/.test(rest);
    const label = rest.replace(/\s*\*$/, '').trim();
    if (!label) {
      invalid.push(i + 1);
      return;
    }
    variables.push({ key: m[1]!, label, required, ...(def ? { default: def } : {}) });
  });
  return { variables, invalid };
}

export function formatVariableLines(vars: TemplateVariableInput[]): string {
  return vars.map((v) => `${v.key}: ${v.label}${v.required ? ' *' : ''}${v.default ? ` = ${v.default}` : ''}`).join('\n');
}

function tplFromManifest(raw: unknown): TemplateFields {
  const t = (raw ?? {}) as Partial<NonNullable<OrgItemInput['channelTemplate']>> & { canvas?: { title?: string } | null };
  return {
    type: t.type ?? 'custom',
    visibility: t.visibility ?? 'public',
    namePattern: t.namePattern ?? '',
    topic: t.topic ?? '',
    variables: formatVariableLines(t.variables ?? []),
    agents: (t.agents ?? []).join(', '),
    workflows: (t.workflows ?? []).join(', '),
    automations: (t.automations ?? []).join(', '),
    ttlDays: t.ttlDays ? String(t.ttlDays) : '',
    canvasTitle: t.canvas?.title ?? '',
  };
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
      tpl: kind === 'channel-template' ? tplFromManifest(item.manifest['channelTemplate']) : EMPTY_TPL,
    };
  }
  return {
    name: '',
    slug: '',
    slugTouched: false,
    description: '',
    category: kind === 'skill' ? 'engineering' : kind === 'channel-template' ? 'team' : 'guidelines',
    tags: '',
    icon: '',
    appliesTo: '',
    content: kind === 'skill' ? skillTemplate() : kind === 'channel-template' ? channelTemplateCanvas() : guidelineTemplate(),
    tpl: EMPTY_TPL,
  };
}

const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

export type EditorErrors = Partial<Record<keyof EditorState | `tpl.${keyof TemplateFields}`, string>>;

export function validateEditor(kind: EditableKind, s: EditorState): EditorErrors {
  const errors: EditorErrors = {};
  if (!s.name.trim()) errors.name = tr('enterAName');
  const slug = s.slugTouched ? s.slug : slugify(s.name);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) errors.slug = tr('lowercaseLettersDigitsAndHyphens');
  if (kind === 'skill' && !s.description.trim()) errors.description = tr('aDescriptionIsRequiredThe');
  if (s.description.length > 1024 && kind === 'skill') errors.description = tr('max1024');
  if (kind === 'channel-template') {
    if (!s.tpl.namePattern.trim()) errors['tpl.namePattern'] = tr('enterNamePattern', { example: 'retro-{{name}}' });
    const ttl = s.tpl.ttlDays.trim();
    if (ttl && !(/^\d+$/.test(ttl) && Number(ttl) >= 1 && Number(ttl) <= 365)) errors['tpl.ttlDays'] = tr('aNumberOfDaysFrom');
    const { invalid } = parseVariableLines(s.tpl.variables);
    if (invalid.length) errors['tpl.variables'] = tr('invalidLines', { lines: invalid.join(', ') });
  } else if (!s.content.trim()) errors.content = tr('theContentCannotBeEmpty');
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
    ...(kind === 'channel-template'
      ? {
          channelTemplate: {
            type: s.tpl.type,
            visibility: s.tpl.visibility,
            namePattern: s.tpl.namePattern.trim(),
            topic: s.tpl.topic.trim(),
            variables: parseVariableLines(s.tpl.variables).variables,
            agents: splitList(s.tpl.agents),
            workflows: splitList(s.tpl.workflows),
            automations: splitList(s.tpl.automations),
            ttlDays: s.tpl.ttlDays.trim() ? Number(s.tpl.ttlDays) : null,
            canvasTitle: s.tpl.canvasTitle.trim(),
          },
        }
      : {}),
  };
}

function NoEditor({ kind }: { kind: string }) {
  const navigate = useNavigate();
  const Icon = isCatalogKind(kind) ? KIND_META[kind].icon : FileQuestion;
  return (
    <EmptyState
      className="h-full"
      icon={<Icon />}
      title={tr('thisItemKindHasNo')}
      description={kind === 'agent' ? browseMessages.t('agentEditorHint') : undefined}
      action={
        <>
          {kind === 'agent' && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/agents/new' })}>
              {browseMessages.t('newAgentInAgents')}
            </Button>
          )}
          <Button variant={kind === 'agent' ? 'secondary' : 'neutral'} icon={<ArrowLeft className="size-4" />} onClick={() => void navigate({ to: '/marketplace' })}>
            {tr('backToTheMarketplace')}
          </Button>
        </>
      }
    />
  );
}

export function CreateOrgItemPage() {
  const { kind } = useParams({ strict: false }) as { kind: string };
  if (!isEditableKind(kind)) return <NoEditor kind={kind} />;
  return <Editor key={`new-${kind}`} kind={kind} />;
}

export function EditOrgItemPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useOrgItem(id);
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) return <EmptyState className="h-full" icon={<TriangleAlert />} title={tr('itemNotFound')} description={optionalErrorMessage(q.error)} />;
  if (!isEditableKind(q.data.kind)) return <NoEditor kind={q.data.kind} />;
  return <Editor key={`${q.data.id}-${q.data.updatedAt}`} kind={q.data.kind} item={q.data} />;
}

function Editor({ kind, item }: { kind: EditableKind; item?: OrgItemEditable }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const [state, setState] = useState<EditorState>(() => initialEditorState(kind, item));
  const [mode, setMode] = useState<EditorMode>('split');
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
  const guard = useLeaveGuard(!readOnly && canEdit && dirty);
  const leave = () => void navigate({ to: '/marketplace', search: { tab: 'mine' } });

  const persist = async (): Promise<OrgItemEditable | null> => {
    setShowErrors(true);
    if (!valid) {
      toast.error(tr('fixTheErrorsInThe'));
      return null;
    }
    try {
      const saved = await save.mutateAsync({ ...(item ? { id: item.id } : { slug }), kind, data: toInput(kind, state) });
      return saved;
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: errorMessage(err) });
      return null;
    }
  };

  const onSave = async () => {
    const saved = await persist();
    if (!saved) return;
    toast.success(tr('draftSaved'), { description: `${saved.slug}@${saved.version}` });
    if (!item) {
      guard.allowLeave();
      void navigate({ to: '/marketplace/edit/$id', params: { id: saved.id }, replace: true });
    }
  };

  const onPublish = async () => {
    const saved = dirty || !item ? await persist() : item;
    if (!saved) return;
    try {
      const published = await publish.mutateAsync({ id: saved.id, notes });
      toast.success(tr('publishedToTheOrganizationS'), { description: tr('youCanInstallItNow', { name: published.name, version: published.version }) });
      setPublishOpen(false);
      guard.allowLeave();
      void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind, slug: published.slug } });
    } catch (err) {
      toast.error(tr('couldNotPublish'), { description: errorMessage(err) });
    }
  };

  const title = item ? state.name || item.name : kind === 'skill' ? tr('newSkill') : kind === 'channel-template' ? tr('newChannelTemplate') : tr('newRules');
  const subtitle = (
    <span className="font-mono text-small">
      {meta.label} · {slug || '…'}
      {item && ` · ${tr('versionWord')} ${item.version}`}
    </span>
  );
  const statusChip = item && <Badge tone={item.status === 'draft' ? 'tag' : 'success'}>{item.status === 'draft' ? tr('draft') : tr('published')}</Badge>;
  const editable = !readOnly && canEdit;
  useBreadcrumbTail({ label: tr('mine'), to: '/marketplace', search: { tab: 'mine' } }, title);
  const shown: EditorErrors = showErrors ? errors : {};

  return (
    <div className="flex h-full flex-col">
      {editable ? (
        <FormBar
          title={title}
          description={subtitle}
          status={statusChip}
          backLabel={tr('myItems')}
          onCancel={leave}
          secondary={
            <Button variant="secondary" icon={<Save className="size-4" />} onClick={() => void onSave()} loading={save.isPending && !publishOpen} disabled={!!item && !dirty}>
              <span className="max-sm:sr-only">{tr('saveDraft')}</span>
            </Button>
          }
          primary={{
            label: tr('publishEllipsis'),
            icon: <Upload className="size-4" />,
            onClick: () => {
              setShowErrors(true);
              if (valid) setPublishOpen(true);
              else toast.error(tr('fixTheErrorsInThe'));
            },
          }}
          more={item ? [{ label: tr('deleteDraft'), icon: <Trash2 className="size-4" />, danger: true, onSelect: () => setDeleteOpen(true) }] : undefined}
        />
      ) : (
        <PageHeader
          back={
            <Link to="/marketplace" search={{ tab: 'mine' }} aria-label={tr('myItems')} title={tr('myItems')}>
              <ArrowLeft />
            </Link>
          }
          title={
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{title}</span>
              {statusChip}
            </span>
          }
          description={subtitle}
          actions={
            readOnly &&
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
                      onError: (err) => toast.error(tr('couldNotCreateAVersion'), { description: errorMessage(err) }),
                    },
                  )
                }
              >
                {tr('newVersion')}
              </Button>
            )
          }
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-7 px-4 py-5 sm:px-8 sm:py-6 lg:grid-cols-[400px_minmax(0,1fr)]">
          {readOnly && <p className="rounded-md border border-line bg-panel px-3 py-2 text-sm text-muted lg:col-span-2">{tr('aPublishedVersionIsImmutable')}</p>}
          <MetaFields
            kind={kind}
            state={state}
            slug={slug}
            errors={shown}
            locked={!editable}
            slugLocked={!!item}
            set={set}
            onSlug={(value) => setState((s) => ({ ...s, slug: value, slugTouched: true }))}
          />
          <ContentPane kind={kind} state={state} mode={mode} onMode={setMode} error={shown.content} readOnly={!editable} onContent={(content) => set('content', content)} />
        </div>
      </div>

      <PublishDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        version={item?.version ?? '0.1.0'}
        firstVersion={!item || item.version === '0.1.0'}
        notes={notes}
        onNotes={setNotes}
        loading={publish.isPending || save.isPending}
        onPublish={() => void onPublish()}
      />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        danger
        title={tr('deleteTheDraft')}
        description={tr('publishedVersionsAreKept')}
        confirmLabel={tr('delete')}
        loading={del.isPending}
        onConfirm={() =>
          item &&
          del.mutate(
            { id: item.id },
            {
              onSuccess: () => {
                toast.success(tr('draftDeleted'));
                guard.allowLeave();
                void navigate({ to: '/marketplace', search: { tab: 'mine' } });
              },
              onError: (err) => toast.error(tr('couldNotDelete'), { description: errorMessage(err) }),
            },
          )
        }
      />
      {guard.dialog}
    </div>
  );
}
