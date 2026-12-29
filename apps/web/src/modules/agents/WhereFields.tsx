import { Laptop } from 'lucide-react';
import { useSession } from '@/shell';
import { Field, Select } from '@/ui';
import { useRunnerDevices } from './api';
import type { AgentFormValues } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

type KnowledgeScope = AgentFormValues['knowledgeScope'];

export function KnowledgeScopeField({ value, onChange }: { value: KnowledgeScope; onChange: (scope: KnowledgeScope) => void }) {
  const { projects } = useSession();
  return (
    <Field label={tr('where.scope')} help={tr('where.scopeHelp')}>
      {(p) => (
        <Select
          {...p}
          value={value.kind === 'project' ? value.projectId : 'org'}
          onChange={(e) => onChange(e.target.value === 'org' ? { kind: 'org' } : { kind: 'project', projectId: e.target.value })}
        >
          <option value="org">{tr('where.org')}</option>
          {projects.map((pr) => (
            <option key={pr.id} value={pr.id}>
              {tr('where.project', { name: pr.name })}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export function RunsOnNote({ storedRunner }: { storedRunner?: string | null | undefined }) {
  const devices = useRunnerDevices();
  const legacy = storedRunner && storedRunner !== 'my-device' ? storedRunner : null;
  const legacyName = legacy?.startsWith('device:') ? (devices.data ?? []).find((d) => `device:${d.id}` === legacy)?.name : null;
  return (
    <div className="space-y-1.5" data-testid="agent-runs-on">
      <p className="text-sm font-medium">{tr('where.runs')}</p>
      <p className="flex items-start gap-2 rounded-lg border border-border-faint bg-surface px-3 py-2 text-sm">
        <Laptop className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <span>{tr('where.payerDevice')}</span>
      </p>
      <p className="text-xs text-muted">{tr('where.payerDeviceHelp')}</p>
      {legacy && (
        <p className="text-xs text-muted" data-testid="agent-legacy-runner">
          {legacy === 'server' ? tr('where.legacyServer') : tr('where.legacyDevice', { name: legacyName ?? tr('where.unknownDevice') })}
        </p>
      )}
    </div>
  );
}
