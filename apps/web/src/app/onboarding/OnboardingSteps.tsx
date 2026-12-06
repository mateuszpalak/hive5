import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CircleCheck, Copy, FolderKanban, FolderPlus, Languages, Monitor } from 'lucide-react';
import { GIT_URL_RE, GITHUB_REPO_RE, roleAtLeast, type InviteRole, type Me, type OrgInviteResponse, type Project, type SkippableOnboardingStep, type User } from '@hive/contracts';
import { api } from '@/lib/api';
import { parseLocalePreference, type LocalePreference } from '@/lib/i18n';
import { coreKeys } from '@/lib/query';
import type { OnboardingStepSlotProps } from '@/module-api';
import { Avatar, Button, cn, DEFAULT_MASCOT, Field, Input, ListGroup, ListRow, PlushArt, Select, toast } from '@/ui';
import { inviteMessage } from '../OrgInvites';
import { useSession } from '../session';
import { onboardingMessages } from './messages';
import { StepFrame } from './StepFrame';
import { projectStepMode } from './steps';
import { useOnboardingFacts } from './use-onboarding-facts';

const { t } = onboardingMessages;

export interface StepStatus {
  /** Continue is enabled */
  ready: boolean;
  /** the step's work is done (no "Skip"); defaults to `ready` */
  done?: boolean;
  busy?: boolean;
  label?: string;
}

type StepProps = Omit<OnboardingStepSlotProps, 'onStatus'> & { onStatus: (s: StepStatus) => void; headingRef: Ref<HTMLHeadingElement> };

const LANGUAGES: { id: LocalePreference; label: () => string; icon: typeof Languages }[] = [
  { id: 'en', label: () => 'English', icon: Languages },
  { id: 'pl', label: () => 'Polski', icon: Languages },
  { id: 'system', label: () => t('welcome.system'), icon: Monitor },
];

/** Welcome: the plush bee, the person's name (as people and agents see it) and the app language. */
export function WelcomeStep({ formId, onStatus, next, headingRef }: StepProps) {
  useOnboardingT();
  const qc = useQueryClient();
  const { user, settings, updateSettings } = useSession();
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);
  const language = parseLocalePreference(settings.locale) ?? 'en';
  const valid = name.trim().length > 0 && name.trim().length <= 80;
  useEffect(() => onStatus({ ready: valid, busy }), [valid, busy, onStatus]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    if (name.trim() !== user.name) {
      setBusy(true);
      try {
        const res = await api.patch<{ user: User }>('/api/me/profile', { name: name.trim() });
        qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, user: res.user } : prev));
      } catch (err) {
        setBusy(false);
        toast.error(t('saveFailed'), { description: (err as Error).message });
        return;
      }
      setBusy(false);
    }
    next();
  };

  return (
    <StepFrame
      art={<PlushArt src={DEFAULT_MASCOT} size="md" className="w-fit" />}
      title={t('welcome.title', { name: firstName(name.trim() || user.name) })}
      lead={t('welcome.body')}
      headingRef={headingRef}
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-6">
        <div className="flex items-start gap-3">
          <Avatar name={name.trim() || user.name} src={user.avatarUrl} size="lg" className="mt-6 shrink-0" />
          <Field label={t('welcome.name')} help={t('welcome.nameHelp')} className="min-w-0 flex-1">
            {(p) => <Input {...p} value={name} maxLength={80} autoComplete="name" onChange={(e) => setName(e.target.value)} />}
          </Field>
        </div>
        <div className="space-y-1.5">
          <p id={`${formId}-lang`} className="text-sm font-medium">
            {t('welcome.language')}
          </p>
          <div role="radiogroup" aria-labelledby={`${formId}-lang`} className="inline-flex flex-wrap gap-1.5">
            {LANGUAGES.map((l) => (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={language === l.id}
                lang={l.id === 'system' ? undefined : l.id}
                onClick={() => void updateSettings({ locale: l.id })}
                className={cn(
                  'inline-flex h-control-md items-center gap-1.5 rounded-full px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&>svg]:size-4',
                  language === l.id ? 'bg-selected font-medium text-fg ring-1 ring-border-strong' : 'text-muted ring-1 ring-border hover:bg-hover hover:text-fg',
                )}
              >
                {language === l.id ? <Check aria-hidden /> : <l.icon aria-hidden />}
                {l.label()}
              </button>
            ))}
          </div>
        </div>
      </form>
    </StepFrame>
  );
}

/** re-render on a language change (the welcome step switches it in place) */
function useOnboardingT() {
  return onboardingMessages.useT();
}

function firstName(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

/** The settings keys of a repository typed in the project step (the legacy keys become its primary repository, PLQ-451). */
export function repoSettings(input: string): Record<string, string> | null {
  const v = input.trim();
  if (!v) return {};
  if (GITHUB_REPO_RE.test(v)) return { githubRepo: v };
  if (GIT_URL_RE.test(v)) return { repoUrl: v };
  return null;
}

/**
 * Project (required, D76): create one (name, and for admins an optional repository) or, when the org
 * already has projects, pick the one to work in. Either way it becomes the current project (the top
 * bar). `again`: the org has no project left, the flow itself is finished.
 */
export function ProjectStep({ formId, onStatus, next, headingRef, again }: StepProps & { again?: boolean }) {
  useOnboardingT();
  const qc = useQueryClient();
  const { org, projects, project, setProject } = useSession();
  const admin = roleAtLeast(org.role, 'admin');
  const mode = projectStepMode(projects.length);
  const [picked, setPicked] = useState<string | 'new' | null>(() => (mode === 'create' ? 'new' : (project?.id ?? (projects.length === 1 ? projects[0]!.id : null))));
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const creating = picked === 'new';
  const repoKeys = admin ? repoSettings(repo) : {};
  const ready = creating ? name.trim().length > 0 && repoKeys !== null : picked !== null;
  const pickedProject = projects.find((p) => p.id === picked);
  const label = creating ? t('project.create') : pickedProject ? t('project.use', { name: pickedProject.name }) : t('continue');
  useEffect(() => onStatus({ ready, busy, label }), [ready, busy, label, onStatus]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    if (!creating) {
      setProject(picked!);
      next();
      return;
    }
    setBusy(true);
    try {
      const { project: created } = await api.post<{ project: Project }>('/api/projects', { name: name.trim(), ...(repoKeys && Object.keys(repoKeys).length ? { settings: repoKeys } : {}) });
      setProject(created.id);
      await qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      next();
    } catch (err) {
      toast.error(t('project.failed'), { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <div className="space-y-4">
      <Field label={t('project.name')}>
        {(p) => <Input {...p} value={name} maxLength={120} placeholder={t('project.namePlaceholder')} autoFocus={mode === 'create'} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {admin ? (
        <Field label={t('project.repo')} help={repoKeys === null ? undefined : t('project.repoHelp')} error={repoKeys === null ? t('project.repoInvalid') : undefined}>
          {(p) => <Input {...p} value={repo} placeholder="acme/web" spellCheck={false} autoCapitalize="off" className="font-mono" onChange={(e) => setRepo(e.target.value)} />}
        </Field>
      ) : (
        <p className="text-xs text-muted">{t('project.repoAdminOnly')}</p>
      )}
    </div>
  );

  return (
    <StepFrame
      title={again ? t('project.titleAgain') : mode === 'pick' ? t('project.pickTitle') : t('project.title')}
      lead={again ? t('project.bodyAgain', { org: org.name }) : mode === 'pick' ? t('project.pickBody') : t('project.body')}
      headingRef={headingRef}
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-4">
        {mode === 'pick' && (
          <div role="radiogroup" aria-label={t('step.project')} className="divide-y divide-border-faint overflow-hidden rounded-xl border border-border bg-surface">
            {projects.map((p) => (
              <ProjectChoice key={p.id} checked={picked === p.id} onPick={() => setPicked(p.id)} title={p.name} description={p.description || undefined} icon={<FolderKanban />} />
            ))}
            <ProjectChoice checked={creating} onPick={() => setPicked('new')} title={t('project.new')} description={t('project.newHelp')} icon={<FolderPlus />} />
          </div>
        )}
        {creating && (mode === 'create' ? form : <div className="rounded-xl bg-fill p-4">{form}</div>)}
        <p className="text-xs text-subtle">{t('project.required')}</p>
      </form>
    </StepFrame>
  );
}

/** One option of the project radio group: a row with a radio mark; arrow keys move between the rows. */
function ProjectChoice({ checked, onPick, title, description, icon }: { checked: boolean; onPick: () => void; title: string; description?: string | undefined; icon: ReactNode }) {
  const move = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    const radios = [...(e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const at = radios.indexOf(e.currentTarget);
    const to = radios[(at + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : radios.length - 1)) % radios.length];
    to?.focus();
    to?.click();
  };
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      onClick={onPick}
      onKeyDown={move}
      className={cn(
        'flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-(--motion-exit) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none',
        checked && 'bg-selected',
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center text-muted [&>svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{title}</span>
        {description && <span className="block truncate text-xs text-muted">{description}</span>}
      </span>
      <span aria-hidden className={cn('grid size-4 shrink-0 place-items-center rounded-full border', checked ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong')}>
        {checked && <Check className="size-3" strokeWidth={3} />}
      </span>
    </button>
  );
}

/** Invite the team (admins and owners): e-mail and role; the invite text to copy, as in Settings → Members (PLQ-477). */
export function TeamStep({ formId, onStatus, next, headingRef }: StepProps) {
  useOnboardingT();
  const qc = useQueryClient();
  const { org } = useSession();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('member');
  const [busy, setBusy] = useState(false);
  const [invited, setInvited] = useState<OrgInviteResponse[]>([]);
  const typed = email.trim().length > 0;
  const ready = typed || invited.length > 0;
  const label = typed ? t('team.invite') : t('continue');
  useEffect(() => onStatus({ ready, done: invited.length > 0, busy, label }), [ready, invited.length, busy, label, onStatus]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!typed) {
      if (invited.length > 0) next();
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<OrgInviteResponse>(`/api/orgs/${org.id}/invites`, { email: email.trim(), role });
      setInvited((list) => [...list.filter((i) => i.invite.email !== res.invite.email), res]);
      setEmail('');
      void qc.invalidateQueries({ queryKey: coreKeys.invites(org.id) });
    } catch (err) {
      toast.error(t('team.failed', { email: email.trim() }), { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const copy = (res: OrgInviteResponse) =>
    void navigator.clipboard
      ?.writeText(inviteMessage({ orgName: org.name, email: res.invite.email, serverUrl: res.serverUrl, expiresAt: res.invite.expiresAt }))
      .then(() => toast.success(t('team.copied')))
      .catch(() => toast.error(t('team.copyFailed')));

  return (
    <StepFrame title={t('team.title')} lead={t('team.body', { org: org.name })} headingRef={headingRef}>
      <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('team.email')} className="min-w-48 flex-1">
            {(p) => <Input {...p} type="email" value={email} autoComplete="off" placeholder={t('team.emailPlaceholder')} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('team.role')} className="w-36">
            {(p) => (
              <Select {...p} value={role} onChange={(e) => setRole(e.target.value as InviteRole)}>
                <option value="member">{t('team.roleMember')}</option>
                <option value="admin">{t('team.roleAdmin')}</option>
              </Select>
            )}
          </Field>
        </div>
        {invited.length > 0 && (
          <section aria-label={t('team.list')}>
            <ListGroup>
              {invited.map((res) => (
                <ListRow
                  key={res.invite.id}
                  leading={<CircleCheck className="text-success" aria-hidden />}
                  title={res.invite.email}
                  description={t('team.invited')}
                  actionsVisible
                  actions={
                    <Button size="sm" variant="outline" icon={<Copy className="size-3.5" />} onClick={() => copy(res)}>
                      {t('team.copy')}
                    </Button>
                  }
                />
              ))}
            </ListGroup>
          </section>
        )}
      </form>
    </StepFrame>
  );
}

const STEP_DONE_LABEL = { device: 'done.device', ai: 'done.ai', team: 'done.team' } as const;

/** Done: what is set up, what was left for later, and where to go (the Dashboard, or a chat with the first agent). */
export function DoneStep({ headingRef, skipped }: { headingRef: Ref<HTMLHeadingElement>; skipped: SkippableOnboardingStep[] }) {
  useOnboardingT();
  const { project } = useSession();
  const facts = useOnboardingFacts();
  const f = facts.data;
  const agents = f?.agents ?? [];
  const rows: { key: string; label: string }[] = [];
  if (project) rows.push({ key: 'project', label: t('done.project', { name: project.name }) });
  if ((f?.devices ?? 0) > 0) rows.push({ key: 'device', label: t(STEP_DONE_LABEL.device) });
  if (f?.claudeConnected) rows.push({ key: 'ai', label: t(STEP_DONE_LABEL.ai) });
  if (agents.length > 0) rows.push({ key: 'agents', label: t('done.agents', { count: agents.length }) });
  if ((f?.team ?? 0) > 0) rows.push({ key: 'team', label: t(STEP_DONE_LABEL.team) });
  const later = skipped.map((s) => t(`step.${s}`));

  return (
    <StepFrame
      art={<PlushArt src="/mascots/default-3.webp" size="md" className="w-fit" />}
      title={t('done.title')}
      lead={project ? t('done.body', { project: project.name }) : t('done.bodyNoProject')}
      headingRef={headingRef}
    >
      {rows.length > 0 && (
        <ListGroup>
          {rows.map((r) => (
            <ListRow key={r.key} leading={<CircleCheck className="text-success" aria-hidden />} title={r.label} />
          ))}
        </ListGroup>
      )}
      {later.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t('done.skipped', { steps: later.join(', ') })}</p>
          <p className="text-xs text-muted">{t('done.skippedHint')}</p>
        </div>
      )}
    </StepFrame>
  );
}

/** The last step's actions, in the page footer like every other step's (D78): the Dashboard, or a chat with the first agent. */
export function DoneActions({ finishing, onFinish }: { finishing: boolean; onFinish: (to: string) => void }) {
  useOnboardingT();
  const facts = useOnboardingFacts();
  const [opening, setOpening] = useState(false);
  const first = facts.data?.agents?.[0] ?? null;

  const chat = async () => {
    if (!first) return;
    setOpening(true);
    try {
      const { channel } = await api.post<{ channel: { id: string } }>('/api/chat/dms', { members: [{ kind: 'agent', id: first.id }] });
      onFinish(`/chat/${channel.id}`);
    } catch (err) {
      setOpening(false);
      toast.error(t('done.chatFailed'), { description: (err as Error).message });
    }
  };

  return (
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
      {first && (
        <Button variant="outline" size="lg" loading={opening} disabled={finishing} onClick={() => void chat()} className="min-w-0">
          <span className="truncate">{t('done.chat', { name: first.name })}</span>
        </Button>
      )}
      <Button variant="primary" size="lg" autoFocus loading={finishing && !opening} disabled={finishing} onClick={() => onFinish('/dashboard')}>
        {t('done.dashboard')}
      </Button>
    </div>
  );
}
