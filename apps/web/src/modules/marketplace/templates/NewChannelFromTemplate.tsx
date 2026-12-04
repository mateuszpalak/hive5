import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowLeft, Bot, Clock, FileText, FlaskConical, Hash, LayoutTemplate, Lock, Pin, Plus } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Id } from '@hive/contracts';
import { useFeature, useFeatureState, useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, Field, Input, FormHeader, Markdown, Select, Spinner, cn, toast } from '@/ui';
import { isEmojiIcon, TEMPLATE_TYPE_LABEL } from '../lib';
import { useChannelTemplates, useCreateFromTemplate, useTemplatePreview, type ChannelTemplateView, type CreateFromTemplateInput } from './api';
import { marketplaceMessages } from '../messages';

const { t: tr } = marketplaceMessages;

/** "Temporary · 7 days" / "Permanent" */
export function ttlLabel(ttlDays: number | null): string {
  if (ttlDays === null) return tr('ttl.permanent');
  return tr('ttl.temporary', { count: ttlDays });
}

/** Today as YYYY-MM-DD in the browser's time zone. */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** A variable default as the person sees it: "{{date}}" is today. */
export function resolvedDefault(v: { default?: string | undefined }, now = new Date()): string {
  return (v.default ?? '').replace(/\{\{\s*date\s*\}\}/g, localToday(now));
}

/** Help text under a field: the template's hint, else the default ("Default: today"). */
export function variableHelp(v: { help?: string | undefined; default?: string | undefined }): string | undefined {
  if (v.help) return v.help;
  if (!v.default) return undefined;
  return tr('defaultValue', { value: /^\{\{\s*date\s*\}\}$/.test(v.default.trim()) ? tr('today') : v.default });
}

/** initial form values: text defaults are shown as placeholders, a date field starts at its default */
export function initialValues(t: ChannelTemplateView, now = new Date()): Record<string, string> {
  return Object.fromEntries(t.variables.map((v) => [v.key, v.type === 'date' && v.default ? resolvedDefault(v, now) : '']));
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** required variables without a value (defaults count as values) */
export function missingRequired(t: ChannelTemplateView, values: Record<string, string>): string[] {
  return t.variables.filter((v) => v.required && !values[v.key]?.trim() && !v.default).map((v) => v.key);
}

/**
 * "New channel from a template" (PLAN §15.1 p.10): pick a template → fill in its variables → preview →
 * create. Creates the channel with its canvas, agents, pinned workflows and TTL.
 */
export function NewChannelFromTemplate({
  initialSlug,
  onDone,
  onCancel,
  actionsTarget,
}: {
  initialSlug?: string | undefined;
  onDone?: (channelId: Id) => void;
  onCancel?: () => void;
  /**
   * D63: where [Cancel] [Create channel] go: the dialog footer or the page header (a portal). Left out,
   * they follow the form; `null` while the target is not mounted yet.
   */
  actionsTarget?: HTMLElement | null;
}) {
  const templates = useChannelTemplates();
  const [slug, setSlug] = useState<string | null>(initialSlug ?? null);
  const selected = templates.data?.find((t) => t.slug === slug) ?? null;
  const actions = (content: ReactNode) => (actionsTarget === undefined ? <div className="flex justify-end gap-2">{content}</div> : actionsTarget ? createPortal(content, actionsTarget) : null);
  const cancel = onCancel && (
    <Button variant="ghost" onClick={onCancel}>
      {tr('cancel')}
    </Button>
  );

  if (templates.isLoading) return <Spinner className="mx-auto my-10 size-5" />;
  if (templates.isError) return <EmptyState icon={<LayoutTemplate />} title={tr('couldNotLoadTheTemplates')} description={(templates.error as Error).message} />;
  if (selected) return <TemplateForm key={selected.slug} template={selected} onBack={() => setSlug(null)} actions={actions} cancel={cancel} {...(onDone ? { onDone } : {})} />;
  return (
    <>
      <TemplatePicker templates={templates.data ?? []} onPick={setSlug} />
      {cancel && actions(cancel)}
    </>
  );
}

function TemplatePicker({ templates, onPick }: { templates: ChannelTemplateView[]; onPick: (slug: string) => void }) {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  if (!templates.length) {
    return <EmptyState icon={<LayoutTemplate />} title={tr('noChannelTemplates')} description={tr('youWillFindTemplatesIn')} />;
  }
  return (
    <div className="space-y-3">
      <ul className="grid gap-2 sm:grid-cols-2" aria-label={tr('channelTemplates')}>
        {templates.map((t) => {
          const usable = (t.installedVersion !== null && t.enabled) || isAdmin;
          return (
            <li key={t.slug}>
              <button
                type="button"
                disabled={!usable}
                onClick={() => onPick(t.slug)}
                className={cn(
                  'flex h-full w-full flex-col gap-2 rounded-xl border border-border bg-surface p-3 text-left transition-colors',
                  usable ? 'hover:border-accent hover:bg-accent-soft/30' : 'cursor-not-allowed opacity-60',
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-lg" aria-hidden>
                    {isEmojiIcon(t.icon) ? t.icon : <LayoutTemplate className="size-4 text-muted" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{t.name}</span>
                    {/* the kind only when it says something the name does not ("Incident / Incident") */}
                    {TEMPLATE_TYPE_LABEL[t.type].toLowerCase() !== t.name.trim().toLowerCase() && <span className="block text-xs text-muted">{TEMPLATE_TYPE_LABEL[t.type]}</span>}
                  </span>
                </span>
                <span className="line-clamp-2 text-xs text-muted">{t.description}</span>
                <span className="mt-auto flex flex-wrap gap-1">
                  <Badge tone={t.ttlDays ? 'warning' : 'neutral'}>
                    <Clock className="size-3" />
                    {ttlLabel(t.ttlDays)}
                  </Badge>
                  {t.visibility === 'private' && (
                    <Badge>
                      <Lock className="size-3" />
                      {tr('private2')}
                    </Badge>
                  )}
                  {t.agents.length > 0 && (
                    <Badge>
                      <Bot className="size-3" />
                      {t.agents.map((a) => a.name).join(', ')}
                    </Badge>
                  )}
                  {t.installedVersion === null && <Badge>{isAdmin ? tr('installsOnCreation') : tr('notInstalled')}</Badge>}
                  {t.installedVersion !== null && !t.enabled && <Badge tone="danger">{tr('off')}</Badge>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {!isAdmin && templates.some((t) => t.installedVersion === null) && <p className="text-xs text-muted">{tr('anOrganizationAdminCanAdd')}</p>}
    </div>
  );
}

function TemplateForm({
  template: t,
  onBack,
  onDone,
  actions,
  cancel,
}: {
  template: ChannelTemplateView;
  onBack: () => void;
  onDone?: (channelId: Id) => void;
  actions: (content: ReactNode) => ReactNode;
  cancel: ReactNode;
}) {
  const { projects, project } = useSession();
  const navigate = useNavigate();
  const create = useCreateFromTemplate();
  const [values, setValues] = useState<Record<string, string>>(() => initialValues(t));
  const [projectId, setProjectId] = useState<Id | null>(project?.id ?? null);
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [showCanvas, setShowCanvas] = useState(false);
  const [touched, setTouched] = useState(false);
  const canvasOn = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const canvasState = useFeatureState(PREVIEW_FEATURE_IDS.canvas);

  const input: CreateFromTemplateInput = useMemo(() => {
    const timeZone = browserTimeZone();
    return {
      slug: t.slug,
      projectId,
      variables: Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim())),
      ...(timeZone ? { timeZone } : {}),
      ...(nameEdited && name.trim() ? { name: name.trim() } : {}),
    };
  }, [t.slug, projectId, values, nameEdited, name]);
  const preview = useTemplatePreview(input);
  useEffect(() => {
    if (!nameEdited && preview.data) setName(preview.data.channelName);
  }, [preview.data, nameEdited]);

  const missing = missingRequired(t, values);
  const submit = () => {
    setTouched(true);
    if (missing.length) return;
    create.mutate(input, {
      onSuccess: (r) => {
        toast.success(tr('channelCreated', { name: r.channel.name }), r.warnings.length ? { description: r.warnings.join(' ') } : undefined);
        if (onDone) onDone(r.channel.id);
        else void navigate({ to: '/chat/$channelId', params: { channelId: r.channel.id } });
      },
      onError: (err) => toast.error(tr('couldNotCreateTheChannel'), { description: (err as Error).message }),
    });
  };

  return (
    <form
      id={TEMPLATE_FORM_ID}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> {tr('anotherTemplate')}
      </button>
      <div className="flex items-center gap-2">
        <span className="text-xl" aria-hidden>
          {isEmojiIcon(t.icon) ? t.icon : <LayoutTemplate className="size-5 text-muted" />}
        </span>
        <h3 className="text-base font-semibold">{t.name}</h3>
      </div>

      {t.variables.map((v) => (
        <Field key={v.key} label={`${v.label}${v.required && !v.default ? ' *' : ''}`} error={touched && missing.includes(v.key) ? tr('thisFieldIsRequired') : undefined} help={variableHelp(v)}>
          {(p) => (
            <Input
              {...p}
              type={v.type === 'date' ? 'date' : 'text'}
              className={v.type === 'date' ? 'w-full sm:w-48' : undefined}
              value={values[v.key] ?? ''}
              placeholder={resolvedDefault(v)}
              maxLength={500}
              onChange={(e) => setValues({ ...values, [v.key]: e.target.value })}
            />
          )}
        </Field>
      ))}

      {projects.length > 0 && (
        <Field label={tr('project')}>
          {(p) => (
            <Select {...p} value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value || null)}>
              <option value="">{tr('noProject')}</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}

      <Field label={tr('channelName')} help={nameEdited ? tr('nameSetManually') : tr('generatedFromTheTemplateYou')}>
        {(p) => (
          <div className="relative">
            <Hash className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
            <Input
              {...p}
              className="pl-8"
              value={name}
              maxLength={80}
              onChange={(e) => {
                setName(e.target.value);
                setNameEdited(true);
              }}
            />
          </div>
        )}
      </Field>

      <ul className="space-y-1.5 rounded-xl border border-border bg-surface-2/50 p-3 text-sm" aria-label={tr('whatGetsCreated')}>
        <li className="flex items-center gap-2">
          {t.visibility === 'private' ? <Lock className="size-4 text-muted" /> : <Hash className="size-4 text-muted" />}
          {t.visibility === 'private' ? tr('privateChannel') : tr('publicChannel')}
          {preview.data?.topic ? <span className="truncate text-muted">· {preview.data.topic}</span> : null}
        </li>
        <li className="flex items-center gap-2">
          <Clock className="size-4 text-muted" />
          {t.ttlDays ? tr('archiveAfter', { count: t.ttlDays }) : tr('permanentChannel')}
        </li>
        {t.agents.length > 0 && (
          <li className="flex items-center gap-2">
            <Bot className="size-4 text-muted" />
            {tr('agentsInTheChannel2')} {t.agents.map((a) => a.name).join(', ')}
          </li>
        )}
        {(t.workflows.length > 0 || t.automations.length > 0) && (
          <li className="flex items-center gap-2">
            <Pin className="size-4 text-muted" />
            {tr('pinned2')} {[...t.workflows, ...t.automations].map((w) => w.name).join(', ')}
          </li>
        )}
        {t.canvas && canvasState && !canvasOn && (
          <li className="flex items-start gap-2 text-warning">
            <FlaskConical className="mt-0.5 size-4 shrink-0" />
            {canvasState && !canvasState.orgEnabled ? tr('theChannelDocumentIsOff') : tr('theChannelDocumentIsA')}
          </li>
        )}
        {t.canvas && (canvasOn || !canvasState || canvasState.orgEnabled) && (
          <li className="flex items-center gap-2">
            <FileText className="size-4 text-muted" />
            {tr('channelDocument')}
            {preview.data?.canvas?.title ? `: ${preview.data.canvas.title}` : ''}
            <button type="button" className="ml-auto text-xs text-accent-hover hover:underline dark:text-accent" onClick={() => setShowCanvas((v) => !v)} aria-expanded={showCanvas}>
              {showCanvas ? tr('hidePreview') : tr('preview')}
            </button>
          </li>
        )}
      </ul>
      {showCanvas && preview.data?.canvas && (
        <div className="max-h-80 overflow-auto rounded-xl border border-border bg-surface p-4 scrollbar-thin" aria-label={tr('channelDocumentPreview')}>
          <Markdown>{preview.data.canvas.body}</Markdown>
        </div>
      )}

      {actions(
        <>
          {cancel}
          <Button type="submit" form={TEMPLATE_FORM_ID} variant="primary" icon={<Plus className="size-4" />} loading={create.isPending}>
            {tr('createChannel')}
          </Button>
        </>,
      )}
    </form>
  );
}

const TEMPLATE_FORM_ID = 'channel-template-form';

/** Dialog version (chat sidebar "+" menu, marketplace). */
export function NewChannelFromTemplateDialog({ open, onClose, initialSlug }: { open: boolean; onClose: () => void; initialSlug?: string }) {
  const navigate = useNavigate();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  return (
    <Dialog open={open} onClose={onClose} size="lg" title={tr('newChannelFromATemplate')} description={tr('theTemplatePreparesTheChannel')} footer={<div ref={setFooter} className="contents" />}>
      {open && (
        <NewChannelFromTemplate
          initialSlug={initialSlug}
          actionsTarget={footer}
          onCancel={onClose}
          onDone={(channelId) => {
            onClose();
            void navigate({ to: '/chat/$channelId', params: { channelId } });
          }}
        />
      )}
    </Dialog>
  );
}

/** Button that opens the dialog, for the chat sidebar / channel list. */
export function NewChannelFromTemplateButton({ className, label = tr('newChannelFromATemplate') }: { className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" className={className} icon={<LayoutTemplate className="size-4" />} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <NewChannelFromTemplateDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** /channels/new: page version (?template=<slug> preselects a template). */
export function NewChannelFromTemplatePage() {
  const search = useSearch({ strict: false }) as { template?: string };
  const navigate = useNavigate();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const leave = () => void navigate({ to: '/chat' });
  // D63: a full-page form: back and the actions in the header
  return (
    <div className="flex h-full flex-col">
      <FormHeader title={tr('newChannelFromATemplate')} description={tr('theTemplatePreparesTheChannel')} onCancel={leave} actionsSlot={setActions} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6">
          <NewChannelFromTemplate initialSlug={search.template} actionsTarget={actions} onCancel={leave} />
        </div>
      </div>
    </div>
  );
}
