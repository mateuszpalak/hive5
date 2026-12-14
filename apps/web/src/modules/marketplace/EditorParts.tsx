import type { ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { Button, Dialog, Field, Input, Markdown, Select, Tabs, Textarea, cn } from '@/ui';
import { IconPicker } from './IconPicker';
import type { EditableKind } from './lib';
import type { EditorErrors, EditorState, TemplateFields } from './OrgItemEditor';
import { TemplateFieldsForm } from './TemplateFieldsForm';
import { itemFormMessages } from './item-form.messages';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

export type EditorMode = 'write' | 'preview' | 'split';

const CATEGORIES = ['engineering', 'product', 'quality', 'security', 'team', 'guidelines', 'general'];

export interface MetaFieldsProps {
  kind: EditableKind;
  state: EditorState;
  slug: string;
  errors: EditorErrors;
  locked: boolean;
  slugLocked: boolean;
  set: <K extends keyof EditorState>(key: K, value: EditorState[K]) => void;
  onSlug: (slug: string) => void;
}

function namePlaceholder(kind: EditableKind): string {
  if (kind === 'skill') return tr('namePlaceholder.skill');
  return kind === 'channel-template' ? tr('namePlaceholder.template') : tr('namePlaceholder.guideline');
}

export function MetaFields({ kind, state, slug, errors, locked, slugLocked, set, onSlug }: MetaFieldsProps) {
  return (
    <fieldset disabled={locked} className="space-y-3.5">
      <Field label={tr('name')} error={errors.name}>
        {(p) => <Input {...p} value={state.name} onChange={(e) => set('name', e.target.value)} placeholder={namePlaceholder(kind)} />}
      </Field>
      <Field label={tr('slug')} help={slugLocked ? tr('theSlugDoesNotChange') : tr('theIdentifierUsedByAgents')} error={errors.slug}>
        {(p) => <Input {...p} className="font-mono text-small" value={slug} disabled={slugLocked} onChange={(e) => onSlug(e.target.value.toLowerCase())} />}
      </Field>
      <Field label={kind === 'skill' ? tr('descriptionWhenToUse') : tr('description')} help={kind === 'skill' ? tr('goesIntoTheSkillMd') : undefined} error={errors.description}>
        {(p) => <Textarea {...p} rows={3} value={state.description} onChange={(e) => set('description', e.target.value)} />}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr('category')}>
          {(p) => (
            <Select {...p} value={state.category} onChange={(e) => set('category', e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('icon')}>{(p) => <IconPicker id={p.id} kind={kind} value={state.icon} disabled={locked} onChange={(icon) => set('icon', icon)} />}</Field>
      </div>
      <Field label={tr('tags')} help={tr('commaSeparated')}>
        {(p) => <Input {...p} value={state.tags} onChange={(e) => set('tags', e.target.value)} placeholder="review, sql" />}
      </Field>
      {kind === 'guideline' && (
        <Field label={tr('appliesTo')} help={tr('languagesOrAreasEG')}>
          {(p) => <Input {...p} value={state.appliesTo} onChange={(e) => set('appliesTo', e.target.value)} />}
        </Field>
      )}
      {kind === 'channel-template' && <TemplateFieldsForm tpl={state.tpl} errors={errors} onChange={(tpl: TemplateFields) => set('tpl', tpl)} />}
    </fieldset>
  );
}

function fileName(kind: EditableKind): string {
  if (kind === 'skill') return 'SKILL.md';
  return kind === 'channel-template' ? tr('canvasMdTheStartingDocument') : 'GUIDELINE.md';
}

export function ContentPane({
  kind,
  state,
  mode,
  onMode,
  error,
  readOnly,
  onContent,
}: {
  kind: EditableKind;
  state: EditorState;
  mode: EditorMode;
  onMode: (mode: EditorMode) => void;
  error: string | undefined;
  readOnly: boolean;
  onContent: (content: string) => void;
}) {
  const preview = (
    <div className="min-h-64 rounded-md border border-line px-4 py-3.5">
      {kind === 'skill' && state.description && (
        <div className="mb-4 border-b border-line pb-3 text-sm">
          <p className="text-xs text-subtle">{tr('whenTheAgentUsesThis')}</p>
          <p className="mt-1">{state.description}</p>
        </div>
      )}
      {state.content.trim() ? <Markdown>{state.content}</Markdown> : <p className="text-sm text-subtle">{tr('thePreviewShowsUpHere')}</p>}
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={cn('flex-1 text-sm font-medium', kind !== 'channel-template' && 'font-mono text-small')}>{fileName(kind)}</span>
        <div role="group" aria-label={itemFormMessages.t('editorView')}>
          <Tabs
            variant="segmented"
            value={mode}
            onChange={onMode}
            items={[
              { id: 'write', label: tr('edit2') },
              { id: 'preview', label: tr('preview') },
              { id: 'split', label: tr('sideBySide') },
            ]}
          />
        </div>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className={cn('grid gap-3', mode === 'split' && 'xl:grid-cols-2')}>
        {mode !== 'preview' && (
          <Textarea
            aria-label={tr('contentMarkdown')}
            className="min-h-[50vh] font-mono text-small leading-[1.55] lg:min-h-[560px]"
            value={state.content}
            readOnly={readOnly}
            onChange={(e) => onContent(e.target.value)}
            spellCheck
          />
        )}
        {mode !== 'write' && <div className={cn(mode === 'split' && 'hidden xl:block')}>{preview}</div>}
      </div>
      {kind === 'skill' && <p className="text-small text-muted">{tr('theFrontmatterNameDescriptionIs')}</p>}
    </div>
  );
}

export function PublishDialog({
  open,
  onClose,
  version,
  firstVersion,
  notes,
  onNotes,
  loading,
  onPublish,
}: {
  open: boolean;
  onClose: () => void;
  version: string;
  firstVersion: boolean;
  notes: string;
  onNotes: (notes: string) => void;
  loading: boolean;
  onPublish: () => void;
}): ReactNode {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('publishToTheOrganizationS')}
      description={tr('versionBecomesImmutableAndVisible', { value: version })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" icon={<Upload className="size-4" />} loading={loading} onClick={onPublish} data-autofocus>
            {tr('publish')}
          </Button>
        </>
      }
    >
      <Field label={tr('whatChangedChangelog')} help={tr('shownOnTheChangesTab')}>
        {(p) => <Textarea {...p} rows={4} value={notes} onChange={(e) => onNotes(e.target.value)} placeholder={firstVersion ? tr('firstVersion') : tr('eGAddedASection')} />}
      </Field>
    </Dialog>
  );
}
