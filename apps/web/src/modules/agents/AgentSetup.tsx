import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronDown, Circle, CircleCheck, ListChecks, Plug, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type { AgentSetupState, AgentSetupStep } from '@hive/contracts';
import { useSession, type AgentDmSlotProps } from '@/shell';
import { Button, cn, Dialog, Spinner, Textarea, toast } from '@/ui';
import { defaultValues, PermissionsField, Picker, WhereFields } from './AgentForm';
import { useAgent, useAgentOptions, useSaveAgent } from './api';
import { ackStep, agentSetupOf, agentSetupPatch, setupProgress, setupSteps, type SetupStepView } from './agent-setup';
import type { AgentDetails, AgentFormValues } from './types';

/** U6 — what is left to set up after the two-step dialog: pinned in the agent's DM and on its page. */
export function useAgentSetup(agent: AgentDetails | null | undefined) {
  const { settings, updateSettings, projects } = useSession();
  const options = useAgentOptions();
  const state = agent ? agentSetupOf(settings, agent.id) : null;
  const projectName = agent?.knowledgeScope.kind === 'project' ? (projects.find((p) => p.id === (agent.knowledgeScope as { projectId: string }).projectId)?.name ?? null) : null;
  const steps = agent && state ? setupSteps(agent, state, options.data, projectName) : [];
  const update = (patch: Partial<AgentSetupState>) => {
    if (!agent) return;
    void updateSettings(agentSetupPatch(settings, agent.id, patch)).catch((err: unknown) => toast.error('Nie udało się zapisać listy', { description: (err as Error).message }));
  };
  return { state, steps, progress: setupProgress(steps), update };
}

const narrow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 639px)').matches;

/** `chat.dm.top` — the checklist pinned above the DM's messages. */
export function AgentSetupDmCard({ agentId, focusComposer }: AgentDmSlotProps) {
  const { data } = useAgent(agentId);
  if (!data?.agent) return null;
  return <AgentSetupCard agent={data.agent} onFirstTask={focusComposer} className="mx-3 mt-3 md:mx-5" />;
}

export function AgentSetupCard({ agent, onFirstTask, className }: { agent: AgentDetails; onFirstTask: () => void; className?: string }) {
  const { state, steps, progress, update } = useAgentSetup(agent);
  const [editing, setEditing] = useState<AgentSetupStep | null>(null);
  // remembered per agent; the first look on a phone starts folded (the DM needs the room)
  const [collapsed, setCollapsed] = useState<boolean>(() => state?.collapsed ?? narrow());
  if (!state || state.dismissed) return null;
  const toggle = () => {
    setCollapsed(!collapsed);
    update({ collapsed: !collapsed });
  };
  const next = steps.find((s) => !s.done);
  const open = (s: SetupStepView) => (s.id === 'first-task' ? onFirstTask() : setEditing(s.id));
  const listId = `agent-setup-${agent.id}`;

  return (
    <section aria-label={`Konfiguracja agenta ${agent.name}`} className={cn('@container shrink-0 rounded-xl border border-border bg-surface-2/60 shadow-raised', className)}>
      <div className="flex items-center gap-1 py-1.5 pr-1.5 pl-3">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={listId}
          onClick={toggle}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span
            className={cn('grid size-8 shrink-0 place-items-center rounded-lg', progress.complete ? 'bg-success-soft text-success' : 'bg-accent-soft text-accent-hover dark:text-accent')}
            aria-hidden
          >
            {progress.complete ? <CircleCheck className="size-4" /> : <ListChecks className="size-4" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{progress.complete ? `${agent.name} ma komplet ustawień` : `Dokończ konfigurację: ${agent.name}`}</span>
            <span className="flex items-center gap-2 text-xs text-muted">
              <span className="whitespace-nowrap tabular-nums">
                {progress.done} z {progress.total}
              </span>
              <span className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-500 ease-out motion-reduce:transition-none"
                  style={{ width: `${(progress.done / progress.total) * 100}%` }}
                />
              </span>
              {collapsed && next && <span className="truncate">Dalej: {next.label.toLowerCase()}</span>}
            </span>
          </span>
          <ChevronDown className={cn('size-4 shrink-0 text-muted transition-transform duration-200 ease-out', !collapsed && 'rotate-180')} aria-hidden />
        </button>
        <Button variant="ghost" size="icon-sm" aria-label="Ukryj listę konfiguracji" title="Ukryj listę (wróci z profilu agenta)" onClick={() => update({ dismissed: true })}>
          <X className="size-4" />
        </Button>
      </div>
      {!collapsed && (
        <ul id={listId} className="grid gap-x-2 border-t border-border p-1.5 @xl:grid-cols-2 @4xl:grid-cols-3">
          {steps.map((s) => (
            <li key={s.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-surface">
              <span className={cn('shrink-0', s.done ? 'text-success' : 'text-subtle')}>
                {s.done ? <CircleCheck className="size-[18px]" aria-label="Zrobione" /> : <Circle className="size-[18px]" aria-label="Do zrobienia" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('block text-sm font-medium', s.done && 'text-muted')}>{s.label}</span>
                <span className="block truncate text-xs text-muted" title={s.hint}>
                  {s.hint}
                </span>
              </span>
              <Button size="sm" variant={s.done ? 'ghost' : 'outline'} onClick={() => open(s)} aria-label={`${s.done ? 'Zmień' : s.action}: ${s.label}`}>
                {s.done ? 'Zmień' : s.action}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && <AgentSetupEditor agent={agent} step={editing} onClose={() => setEditing(null)} onSaved={(s) => update({ done: ackStep(state, s) })} />}
    </section>
  );
}

/** In the agent's profile panel: the checklist was hidden, but not everything is set yet. */
export function AgentSetupResume({ agent }: { agent: AgentDetails }) {
  const { state, progress, update } = useAgentSetup(agent);
  if (!state?.dismissed || progress.complete) return null;
  return (
    <p className="flex items-center gap-2 text-xs text-muted">
      <ListChecks className="size-4 shrink-0" aria-hidden />
      <span className="tabular-nums">
        Konfiguracja: {progress.done} z {progress.total}
      </span>
      <button type="button" className="font-medium text-link hover:text-link-hover hover:underline" onClick={() => update({ dismissed: false, collapsed: false })}>
        Pokaż listę
      </button>
    </p>
  );
}

type EditorStep = Exclude<AgentSetupStep, 'first-task'>;

const EDITOR: Record<EditorStep, { title: string; description: string }> = {
  instructions: { title: 'Instrukcje', description: 'Jak agent pracuje i czego unika. Zasady organizacji, projektu i Twoja pamięć dochodzą do nich automatycznie.' },
  skills: { title: 'Skille', description: 'Specjalistyczne instrukcje (SKILL.md), po które agent sięga, gdy są potrzebne.' },
  apps: { title: 'Aplikacje', description: 'Integracje, z których narzędzi agent może korzystać.' },
  permissions: { title: 'Uprawnienia narzędzi', description: 'Co agent może zmieniać sam, a o co najpierw zapyta.' },
  project: { title: 'Projekt i repozytorium', description: 'Z jakiej wiedzy i kodu agent korzysta domyślnie i gdzie pracuje.' },
};

/** One section of the agent form in a dialog; saving it ticks the step. */
export function AgentSetupEditor({ agent, step, onClose, onSaved }: { agent: AgentDetails; step: AgentSetupStep; onClose: () => void; onSaved: (step: AgentSetupStep) => void }) {
  const navigate = useNavigate();
  const { projects, hasRole } = useSession();
  const options = useAgentOptions();
  const save = useSaveAgent(agent.id);
  const [v, setV] = useState<AgentFormValues>(() => defaultValues(agent));
  if (step === 'first-task') return null;
  const meta = EDITOR[step];
  const submit = () =>
    save.mutate(v, {
      onSuccess: () => {
        toast.success(`Zapisano: ${meta.title.toLowerCase()}`);
        onSaved(step);
        onClose();
      },
      onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
    });

  let body: ReactNode;
  switch (step) {
    case 'instructions':
      body = (
        <Textarea
          value={v.instructions}
          onChange={(e) => setV({ ...v, instructions: e.target.value })}
          className="min-h-64 font-mono text-[13px]"
          placeholder={'## Jak pracujesz\n- …'}
          aria-label="Instrukcje"
          data-autofocus
        />
      );
      break;
    case 'skills':
    case 'apps':
      body = options.isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-3">
          <Picker
            options={(step === 'skills' ? options.data?.skills : options.data?.apps) ?? []}
            value={step === 'skills' ? v.skills : v.apps}
            onChange={(list) => setV(step === 'skills' ? { ...v, skills: list } : { ...v, apps: list })}
            icon={step === 'skills' ? <Sparkles /> : <Plug />}
            emptyText={step === 'skills' ? 'Brak skilli w organizacji.' : 'Brak aplikacji w organizacji.'}
            kindLabel={step === 'skills' ? 'skill' : 'aplikacja'}
          />
          <p className="text-xs text-muted">
            Czegoś brakuje?{' '}
            <Link to="/marketplace" search={{ tab: step === 'skills' ? 'skill' : 'app' }} onClick={onClose} className="font-medium text-link hover:text-link-hover hover:underline">
              {hasRole('admin') ? 'Zainstaluj w Marketplace' : 'Zobacz w Marketplace'}
            </Link>
          </p>
        </div>
      );
      break;
    case 'permissions':
      body = <PermissionsField value={v.permissions} onChange={(permissions) => setV({ ...v, permissions })} />;
      break;
    case 'project':
      body = (
        <div className="space-y-3">
          <WhereFields knowledgeScope={v.knowledgeScope} runnerTarget={v.runnerTarget} onChange={(patch) => setV({ ...v, ...patch })} />
          <p className="text-xs text-muted">
            {projects.length === 0 ? `W organizacji nie ma jeszcze projektu${hasRole('admin') ? ', utworzysz go' : ''}` : 'Repozytorium GitHub przypisujesz do projektu'} w{' '}
            <Link to="/settings" search={{ tab: 'projects' } as never} onClick={onClose} className="font-medium text-link hover:text-link-hover hover:underline">
              Ustawienia → Projekty
            </Link>
            .
          </p>
        </div>
      );
      break;
  }

  return (
    <Dialog
      open
      onClose={onClose}
      size={step === 'skills' || step === 'apps' || step === 'permissions' ? 'lg' : 'md'}
      title={`${meta.title} · ${agent.name}`}
      description={meta.description}
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            icon={<SlidersHorizontal className="size-4" />}
            onClick={() => {
              onClose();
              void navigate({ to: '/agents/$agentId/edit', params: { agentId: agent.id } });
            }}
          >
            Wszystkie ustawienia
          </Button>
          <Button variant="outline" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            Zapisz
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
