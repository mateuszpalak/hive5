import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Columns2, Eye, PenLine, Plus, Save, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useLeaveGuard, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, FormHeader, FullPageSpinner, Input, Markdown, PageHeader, Select, Tabs, Textarea, cn, toast } from '@/ui';
import { useDeleteOrgItem, useNewOrgItemVersion, useOrgItem, usePublishOrgItem, useSaveOrgItem } from './api';
import { CHANNEL_TEMPLATE_TYPES } from '@hive/contracts';
import { channelTemplateCanvas, guidelineTemplate, isEditableKind, KIND_META, skillTemplate, slugify, TEMPLATE_TYPE_LABEL, type EditableKind } from './lib';
import type { OrgItemEditable, OrgItemInput } from './types';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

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
  /** channel-template fields (strings as typed in the form) */
  tpl: TemplateFields;
}

export interface TemplateFields {
  type: NonNullable<OrgItemInput['channelTemplate']>['type'];
  visibility: 'public' | 'private';
  namePattern: string;
  topic: string;
  /** one per line: `key: Label`, `*` = required, `= value` = default */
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

/** `severity: Severity * = SEV-2` → variable; invalid lines are reported by line number. */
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

/** Validation shared by the form (mirrors the server rules; the server is the source of truth). */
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

/** /marketplace/create/$kind */
export function CreateOrgItemPage() {
  const { kind } = useParams({ strict: false }) as { kind: string };
  if (!isEditableKind(kind)) return <EmptyState className="h-full" title={tr('thisItemKindHasNo')} />;
  return <Editor key={`new-${kind}`} kind={kind} />;
}

/** /marketplace/edit/$id */
export function EditOrgItemPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useOrgItem(id);
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) return <EmptyState className="h-full" icon={<TriangleAlert />} title={tr('itemNotFound')} description={(q.error as Error | null)?.message} />;
  if (!isEditableKind(q.data.kind)) return <EmptyState className="h-full" title={tr('thisItemKindHasNo')} />;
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
  // D63: leaving with unsaved changes asks first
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
      toast.error(tr('couldNotSave'), { description: (err as Error).message });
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
      toast.success(tr('publishedToTheOrganizationS'), { description: tr('anAdminCanInstallIt', { name: published.name, version: published.version }) });
      setPublishOpen(false);
      guard.allowLeave();
      void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind, slug: published.slug } });
    } catch (err) {
      toast.error(tr('couldNotPublish'), { description: (err as Error).message });
    }
  };

  const preview = (
    <div className="min-h-64 rounded-lg border border-border bg-surface p-4">
      {kind === 'skill' && state.description && (
        <div className="mb-4 rounded-lg border border-accent/30 bg-accent-soft/40 p-3 text-sm">
          <p className="text-xs font-semibold text-muted uppercase">{tr('whenTheAgentUsesThis')}</p>
          <p className="mt-1">{state.description}</p>
        </div>
      )}
      {state.content.trim() ? <Markdown>{state.content}</Markdown> : <p className="text-sm text-subtle">{tr('thePreviewShowsUpHere')}</p>}
    </div>
  );

  const editor = (
    <Textarea
      aria-label={tr('contentMarkdown')}
      className="min-h-[50vh] font-mono text-[13px]"
      value={state.content}
      readOnly={readOnly || !canEdit}
      onChange={(e) => set('content', e.target.value)}
      spellCheck
    />
  );

  const title = item ? state.name || item.name : kind === 'skill' ? tr('newSkill') : kind === 'channel-template' ? tr('newChannelTemplate') : tr('newRules');
  const subtitle = (
    <>
      {meta.label} · <span className="font-mono">{slug || '…'}</span>
      {item && (
        <>
          {' '}
          · {tr('versionWord')} <span className="font-mono">{item.version}</span>
        </>
      )}
    </>
  );
  const statusChip = item && <Badge tone={item.status === 'draft' ? 'info' : 'success'}>{item.status === 'draft' ? tr('draft') : tr('published')}</Badge>;
  const editable = !readOnly && canEdit;

  return (
    <div className="flex h-full flex-col">
      {editable ? (
        <FormHeader
          title={title}
          description={subtitle}
          status={statusChip}
          backLabel={tr('myItems')}
          onCancel={leave}
          secondary={
            <Button variant="outline" icon={<Save className="size-4" />} onClick={() => void onSave()} loading={save.isPending && !publishOpen} disabled={!!item && !dirty}>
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
                      onError: (err) => toast.error(tr('couldNotCreateAVersion'), { description: (err as Error).message }),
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
        <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 sm:py-6">
          {readOnly && <p className="mb-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted">{tr('aPublishedVersionIsImmutable')}</p>}

          <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
            <fieldset disabled={readOnly || !canEdit} className="space-y-4">
              <Field label={tr('name')} error={showErrors ? errors.name : undefined}>
                {(p) => (
                  <Input
                    {...p}
                    value={state.name}
                    onChange={(e) => set('name', e.target.value)}
                    placeholder={kind === 'skill' ? tr('namePlaceholder.skill') : kind === 'channel-template' ? tr('namePlaceholder.template') : tr('namePlaceholder.guideline')}
                  />
                )}
              </Field>
              <Field label={tr('slug')} help={item ? tr('theSlugDoesNotChange') : tr('theIdentifierUsedByAgents')} error={showErrors ? errors.slug : undefined}>
                {(p) => <Input {...p} className="font-mono" value={slug} disabled={!!item} onChange={(e) => setState((s) => ({ ...s, slug: e.target.value.toLowerCase(), slugTouched: true }))} />}
              </Field>
              <Field
                label={kind === 'skill' ? tr('descriptionWhenToUse') : tr('description')}
                help={kind === 'skill' ? tr('goesIntoTheSkillMd') : undefined}
                error={showErrors ? errors.description : undefined}
              >
                {(p) => <Textarea {...p} rows={4} value={state.description} onChange={(e) => set('description', e.target.value)} />}
              </Field>
              <div className="grid grid-cols-[1fr_5rem] gap-3">
                <Field label={tr('category')}>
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
                <Field label={tr('icon')}>{(p) => <Input {...p} value={state.icon} maxLength={8} placeholder="🧩" onChange={(e) => set('icon', e.target.value)} />}</Field>
              </div>
              <Field label={tr('tags')} help={tr('commaSeparated')}>
                {(p) => <Input {...p} value={state.tags} onChange={(e) => set('tags', e.target.value)} placeholder="review, sql" />}
              </Field>
              {kind === 'guideline' && (
                <Field label={tr('appliesTo')} help={tr('languagesOrAreasEG')}>
                  {(p) => <Input {...p} value={state.appliesTo} onChange={(e) => set('appliesTo', e.target.value)} />}
                </Field>
              )}
              {kind === 'channel-template' && <TemplateFieldsForm tpl={state.tpl} errors={showErrors ? errors : {}} onChange={(tpl) => set('tpl', tpl)} />}
            </fieldset>

            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{kind === 'skill' ? 'SKILL.md' : kind === 'channel-template' ? tr('canvasMdTheStartingDocument') : 'GUIDELINE.md'}</span>
                <Tabs
                  className="ml-auto"
                  variant="pill"
                  value={mode}
                  onChange={setMode}
                  items={[
                    { id: 'write', label: tr('edit2'), icon: <PenLine /> },
                    { id: 'preview', label: tr('preview'), icon: <Eye /> },
                    { id: 'split', label: tr('sideBySide'), icon: <Columns2 /> },
                  ]}
                />
              </div>
              {showErrors && errors.content && <p className="text-xs text-danger">{errors.content}</p>}
              <div className={cn('grid gap-3', mode === 'split' && 'xl:grid-cols-2')}>
                {mode !== 'preview' && editor}
                {mode !== 'write' && <div className={cn(mode === 'split' && 'hidden xl:block')}>{preview}</div>}
              </div>
              {kind === 'skill' && <p className="text-xs text-muted">{tr('theFrontmatterNameDescriptionIs')}</p>}
            </div>
          </div>
        </div>
      </div>

      <Dialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        title={tr('publishToTheOrganizationS')}
        description={tr('versionBecomesImmutableAndVisible', { value: item?.version ?? '0.1.0' })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPublishOpen(false)}>
              {tr('cancel')}
            </Button>
            <Button variant="primary" icon={<Upload className="size-4" />} loading={publish.isPending || save.isPending} onClick={() => void onPublish()} data-autofocus>
              {tr('publish')}
            </Button>
          </>
        }
      >
        <Field label={tr('whatChangedChangelog')} help={tr('shownOnTheChangesTab')}>
          {(p) => <Textarea {...p} rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={item && item.version !== '0.1.0' ? tr('eGAddedASection') : tr('firstVersion')} />}
        </Field>
      </Dialog>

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
              onError: (err) => toast.error(tr('couldNotDelete'), { description: (err as Error).message }),
            },
          )
        }
      />
      {guard.dialog}
    </div>
  );
}

/** Channel-template part of the editor (PLAN §15.1 p.10). */
function TemplateFieldsForm({ tpl, errors, onChange }: { tpl: TemplateFields; errors: EditorErrors; onChange: (tpl: TemplateFields) => void }) {
  const set = <K extends keyof TemplateFields>(key: K, value: TemplateFields[K]) => onChange({ ...tpl, [key]: value });
  return (
    <div className="space-y-4 rounded-xl border border-border p-3">
      <p className="text-sm font-medium">{tr('channelFromATemplate')}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr('type')}>
          {(p) => (
            <Select {...p} value={tpl.type} onChange={(e) => set('type', e.target.value as TemplateFields['type'])}>
              {CHANNEL_TEMPLATE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TEMPLATE_TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('visibility')}>
          {(p) => (
            <Select {...p} value={tpl.visibility} onChange={(e) => set('visibility', e.target.value as TemplateFields['visibility'])}>
              <option value="public">{tr('public')}</option>
              <option value="private">{tr('private')}</option>
            </Select>
          )}
        </Field>
      </div>
      <Field label={tr('channelNamePattern')} help={tr('namePatternHelp', { variables: '{{name}}, {{date}}, {{owner}}, {{project}}' })} error={errors['tpl.namePattern']}>
        {(p) => <Input {...p} className="font-mono" value={tpl.namePattern} onChange={(e) => set('namePattern', e.target.value)} placeholder="retro-{{date}}" />}
      </Field>
      <Field label={tr('channelTopic')}>{(p) => <Input {...p} value={tpl.topic} onChange={(e) => set('topic', e.target.value)} placeholder={tr('topicPlaceholder', { name: '{{name}}' })} />}</Field>
      <Field label={tr('formFields')} help={tr('onePerLineKeyLabel')} error={errors['tpl.variables']}>
        {(p) => <Textarea {...p} rows={3} className="font-mono text-xs" value={tpl.variables} onChange={(e) => set('variables', e.target.value)} placeholder={tr('variablesPlaceholder')} />}
      </Field>
      <Field label={tr('startingDocumentTitle')}>{(p) => <Input {...p} value={tpl.canvasTitle} onChange={(e) => set('canvasTitle', e.target.value)} />}</Field>
      <Field label={tr('agentsInTheChannel')} help={tr('agentSlugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.agents} onChange={(e) => set('agents', e.target.value)} placeholder="tech-planner" />}
      </Field>
      <Field label={tr('pinnedWorkflows')} help={tr('slugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.workflows} onChange={(e) => set('workflows', e.target.value)} />}
      </Field>
      <Field label={tr('pinnedAutomations')} help={tr('slugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.automations} onChange={(e) => set('automations', e.target.value)} />}
      </Field>
      <Field label={tr('lifetimeDaysWithoutActivity')} help={tr('emptyAPermanentChannel')} error={errors['tpl.ttlDays']}>
        {(p) => <Input {...p} inputMode="numeric" value={tpl.ttlDays} onChange={(e) => set('ttlDays', e.target.value)} placeholder="7" />}
      </Field>
    </div>
  );
}
