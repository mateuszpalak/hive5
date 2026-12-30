import type { ReactNode } from 'react';
import type { AgentGuardSettings } from '@hive/contracts';
import { Select, Switch } from '@/ui';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

export function GuardsField({ value, onChange }: { value: AgentGuardSettings; onChange: (v: AgentGuardSettings) => void }) {
  const row = (label: string, help: string, control: ReactNode) => (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{help}</p>
      </div>
      {control}
    </div>
  );
  return (
    <div className="space-y-3">
      {row(
        tr('guards.todo'),
        tr('guards.todoHelp'),
        <div className="flex items-center gap-2">
          {value.todoContinuation.enabled && (
            <Select
              value={String(value.todoContinuation.maxPerPrompt)}
              onChange={(e) => onChange({ ...value, todoContinuation: { ...value.todoContinuation, maxPerPrompt: Number(e.target.value) } })}
              className="w-auto"
              aria-label={tr('guards.todoTimes')}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {tr('guards.max', { n })}
                </option>
              ))}
            </Select>
          )}
          <Switch
            label={tr('guards.todo')}
            checked={value.todoContinuation.enabled}
            onChange={(on) => onChange({ ...value, todoContinuation: { enabled: on, maxPerPrompt: value.todoContinuation.maxPerPrompt || 3 } })}
          />
        </div>,
      )}
      {row(tr('guards.reply'), tr('guards.replyHelp'), <Switch label={tr('guards.reply')} checked={value.replyGuard} onChange={(on) => onChange({ ...value, replyGuard: on })} />)}
      {row(
        tr('guards.reinject'),
        tr('guards.reinjectHelp'),
        <Switch label={tr('guards.reinject')} checked={value.reinjectAfterCompact} onChange={(on) => onChange({ ...value, reinjectAfterCompact: on })} />,
      )}
    </div>
  );
}
