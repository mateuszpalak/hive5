import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import { useSession } from '@/shell';
import { Field, Select } from '@/ui';
import { TagsInput } from './components';
import { TYPE_LABEL } from './labels';
import type { ScopeInput } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

function scopeNote(type: KnowledgeDocType, scope: ScopeInput): string {
  if (type === 'guideline' && scope.kind !== 'user') return scope.kind === 'project' ? tr('projectRulesAdded') : tr('orgRulesAdded');
  if (scope.kind === 'user') return tr('visibleOnlyToYouAnd');
  if (scope.kind === 'agent') return tr('agentMemory');
  return tr('visibleToTheWholeTeam');
}

export function DocFields({
  type,
  onType,
  typeOptions,
  scope,
  scopeInput,
  onScope,
  tags,
  onTags,
  toolbar,
}: {
  type: KnowledgeDocType;
  onType: (type: KnowledgeDocType) => void;
  typeOptions: readonly KnowledgeDocType[];
  scope: string;
  scopeInput: ScopeInput;
  onScope: (scope: string) => void;
  tags: string[];
  onTags: (tags: string[]) => void;
  toolbar: ReactNode;
}) {
  const { projects } = useSession();
  const rule = type === 'guideline' && scopeInput.kind !== 'user';
  return (
    <>
      <div className="flex flex-wrap items-end gap-2.5">
        <Field label={tr('type')} className="w-full sm:w-56">
          {(p) => (
            <Select {...p} value={type} onChange={(e) => onType(e.target.value as KnowledgeDocType)}>
              {typeOptions.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('scope')} className="w-full sm:w-48">
          {(p) => (
            <Select {...p} value={scope} onChange={(e) => onScope(e.target.value)}>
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
        <Field label={tr('tags')} className="w-full sm:w-72">
          {(p) => <TagsInput id={p.id} value={tags} onChange={onTags} />}
        </Field>
        <div data-editor-toolbar className="ml-auto flex flex-wrap items-center gap-2">
          {toolbar}
        </div>
      </div>
      <p className="flex items-start gap-2 text-small text-muted">
        {rule && <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
        {scopeNote(type, scopeInput)}
      </p>
    </>
  );
}
