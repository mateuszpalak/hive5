import { Component, createContext, useContext, useId, useState, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Building2,
  ChevronRight,
  Download,
  FlaskConical,
  FolderKanban,
  KeyRound,
  Monitor,
  MonitorSmartphone,
  Moon,
  Palette,
  Pencil,
  Plus,
  Sun,
  Trash2,
  User as UserIcon,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import type { ApiTokenInfo, OrgMembersResponse, OrgRole, Project, ProjectsResponse, ThemePreference } from '@hive/contracts';
import { api } from '@/lib/api';
import { usePresence } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import { useSplashSound } from '@/lib/splash-sound';
import { useTheme } from '@/lib/theme';
import { parseUpdateChannel, UPDATE_CHANNEL_LABEL, UPDATE_CHANNELS, useUpdateChannel } from '@/lib/update-channel';
import { useServerCapability } from '@/lib/server-contract';
import { platform } from '@/platform';
import type { SettingsCardSlot } from '@/module-api';
import { Avatar, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Input, PageHeader, Select, StatusMark, Switch, Tabs, cn, personStatus, toast, type TabItem } from '@/ui';
import { settingsPanels } from './modules';
import { settingsCardsFor } from './settings-cards';
import { DeviceNotificationsCard, NotificationKindsCard, NotificationSoundCard } from './NotificationsSettings';
import { useSession } from './session';
import { useSectionSidebarOpen } from './shell-layout';
import { SidebarHeading, SidebarLink } from './sidebar-parts';
import { CreateProjectDialog } from './CreateProjectDialog';
import { EditProjectDialog } from './EditProjectDialog';
import { InviteDialog, PendingInvites } from './OrgInvites';
import { FirstRunPage } from './FirstRunPage';
import { ExperimentalPanel } from './ExperimentalPanel';
import { OwnProfileCard } from './profile/OwnProfileCard';
import { ProfileTrigger } from './profile/ProfileTrigger';
import { StatusBarSettingsCard } from './status-bar/StatusBarSettingsCard';

const ROLE_LABEL: Record<OrgRole, string> = { owner: 'Właściciel', admin: 'Administrator', member: 'Członek' };

/** switches the settings section (the landing page links to the others) */
const OpenSection = createContext<(id: string) => void>(() => {});

const THEMES: { id: ThemePreference; label: string; icon: LucideIcon }[] = [
  { id: 'system', label: 'Systemowy', icon: Monitor },
  { id: 'light', label: 'Jasny', icon: Sun },
  { id: 'dark', label: 'Ciemny', icon: Moon },
];

/** what each section is for — the landing page lists the ones this person can open, in this order */
const SECTION_HINT: Record<string, string> = {
  appearance: 'Motyw, dymki, rozmiar tekstu i tapeta rozmów',
  notifications: 'Co Cię powiadamia i na którym urządzeniu',
  'ai-accounts': 'Konta Claude i Codex, na których pracują Twoi agenci',
  devices: 'Komputery, na których mogą pracować agenci',
  projects: 'Repozytoria, Linear i Sentry dla projektów',
  org: 'Osoby w organizacji i ich role',
  team: 'Kto ma wolne limity i komu zlecić pracę',
  tokens: 'Dostęp dla Claude Code i własnych skryptów',
};

/** light / dark / follow the system: only in Appearance (the overview shows the current choice and links here) */
function ThemePicker() {
  const { updateSettings } = useSession();
  const [theme, setTheme] = useTheme();
  const id = useId();
  return (
    <>
      <span id={id} className="text-sm font-medium">
        Motyw
      </span>
      <div role="radiogroup" aria-labelledby={id} className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={theme === t.id}
            onClick={() => {
              setTheme(t.id);
              void updateSettings({ theme: t.id });
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors [&>svg]:size-4',
              theme === t.id ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
            )}
          >
            <t.icon aria-hidden />
            {t.label}
          </button>
        ))}
      </div>
    </>
  );
}

/** Appearance: the app theme here, the chat look from the chat module (`appearance` slot) */
function AppearancePanel() {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <ThemePicker />
      </div>
    </Card>
  );
}

function ProfilePanel() {
  const { projects, hasRole } = useSession();
  const [theme] = useTheme();
  const openSection = useContext(OpenSection);
  const panels = settingsPanelDefs(hasRole);
  const sections = Object.keys(SECTION_HINT).flatMap((id) => panels.filter((p) => p.id === id)); // in SECTION_HINT order
  const projectWord = { one: 'projekt', few: 'projekty' }[new Intl.PluralRules('pl-PL').select(projects.length) as 'one' | 'few'] ?? 'projektów';
  const meta: Record<string, string | undefined> = {
    appearance: `Motyw: ${THEMES.find((t) => t.id === theme)?.label.toLowerCase() ?? theme}`,
    projects: projects.length ? `${projects.length} ${projectWord}` : undefined,
  };
  return (
    <div className="space-y-4">
      <OwnProfileCard />
      {sections.length > 0 && (
        <Card>
          <CardHeader title="Najważniejsze ustawienia" />
          <ul className="divide-y divide-border">
            {sections.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => openSection(p.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2">
                  <p.icon className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{p.label}</span>
                    <span className="block truncate text-xs text-muted">{SECTION_HINT[p.id]}</span>
                  </span>
                  {meta[p.id] && <span className="shrink-0 text-xs text-subtle tabular-nums">{meta[p.id]}</span>}
                  <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function MemberRow({ m, canEdit, isOwner, canRemove }: { m: OrgMembersResponse['members'][number]; canEdit: boolean; isOwner: boolean; canRemove: boolean }) {
  const presence = usePresence(m.userId);
  const { org } = useSession();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState(false);
  // PLQ-477: remove a person from the org (their sessions end when it was their only org)
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/orgs/${org.id}/members/${m.userId}`),
    onSuccess: () => {
      setRemoving(false);
      void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
    },
    onError: (err) => toast.error('Nie udało się usunąć osoby z organizacji', { description: (err as Error).message }),
  });
  const change = useMutation({
    mutationFn: (role: OrgRole) => api.patch(`/api/orgs/${org.id}/members/${m.userId}`, { role }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) }),
    onError: (err) => toast.error('Nie udało się zmienić roli', { description: (err as Error).message }),
  });
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <ProfileTrigger target={{ kind: 'user', id: m.userId }} name={m.user.name} labelled className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-0.5 -m-0.5 hover:bg-surface-2">
        <Avatar name={m.user.name} src={m.user.avatarUrl} size="sm" status={presence} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <span className="min-w-0 truncate">{m.user.name}</span>
            <StatusMark status={personStatus(m.user)} />
          </span>
          <span className="block truncate text-xs text-muted">{[m.user.title, m.user.email].filter(Boolean).join(' · ')}</span>
        </span>
      </ProfileTrigger>
      {canEdit && (isOwner || m.role !== 'owner') ? (
        <Select value={m.role} onChange={(e) => change.mutate(e.target.value as OrgRole)} className="w-40" disabled={change.isPending}>
          <option value="member">{ROLE_LABEL.member}</option>
          <option value="admin">{ROLE_LABEL.admin}</option>
          {isOwner && <option value="owner">{ROLE_LABEL.owner}</option>}
        </Select>
      ) : (
        <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
      )}
      {canRemove && (
        <Button variant="ghost" size="icon-sm" aria-label={`Usuń ${m.user.name} z organizacji`} title="Usuń z organizacji" onClick={() => setRemoving(true)}>
          <UserMinus className="size-4" />
        </Button>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        danger
        title={`Usunąć ${m.user.name} z organizacji?`}
        description="Ta osoba straci dostęp do rozmów, agentów i projektów zespołu. Wróci tylko po nowym zaproszeniu."
        confirmLabel="Usuń"
      />
    </li>
  );
}

function OrgPanel() {
  const { org, user, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const isOwner = hasRole('owner');
  // an older server has no invites: keep the button hidden only when it says so
  const invitesSupported = useServerCapability('org-invites') !== false;
  const [inviting, setInviting] = useState(false);
  const members = useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`) });
  return (
    <Card>
      <CardHeader
        title={org.name}
        description={
          isAdmin && invitesSupported
            ? 'Członkowie organizacji. Zaproś nowe osoby przyciskiem „Zaproś”. Administrator serwera może też wpuścić adresy z listy dozwolonych (HIVE_ALLOWED_EMAILS / HIVE_ALLOWED_DOMAINS).'
            : 'Członkowie organizacji. Nowe osoby dołączają z zaproszenia albo z listy dozwolonych na serwerze.'
        }
        actions={
          isAdmin &&
          invitesSupported && (
            <Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              Zaproś
            </Button>
          )
        }
      />
      <ul className="divide-y divide-border">
        {members.data?.members.map((m) => (
          <MemberRow key={m.userId} m={m} canEdit={isAdmin} isOwner={isOwner} canRemove={isAdmin && invitesSupported && m.userId !== user.id && (isOwner || m.role !== 'owner')} />
        ))}
      </ul>
      {isAdmin && invitesSupported && <PendingInvites orgId={org.id} orgName={org.name} />}
      {isAdmin && invitesSupported && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </Card>
  );
}

function ProjectsPanel() {
  const { org, projects, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const all = useQuery({
    queryKey: [...coreKeys.projects(org.id), 'with-archived'],
    queryFn: () => api.get<ProjectsResponse>('/api/projects?archived=1'),
    enabled: isAdmin && showArchived,
  });
  const list = showArchived && all.data ? all.data.projects : projects;
  return (
    <Card>
      <CardHeader
        title="Projekty"
        description={isAdmin ? 'Repozytoria, mapowania Linear i Sentry oraz archiwizacja. Kliknij projekt, aby edytować.' : undefined}
        actions={
          isAdmin && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowArchived((v) => !v)}>
                {showArchived ? 'Ukryj zarchiwizowane' : 'Pokaż zarchiwizowane'}
              </Button>
              <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                Nowy projekt
              </Button>
            </div>
          )
        }
      />
      {list.length === 0 ? (
        <p className="p-4 text-sm text-muted">Brak projektów.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((p) => {
            const content = (
              <>
                <FolderKanban className="size-4 shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {p.name}
                    {p.archivedAt && <Badge>Zarchiwizowany</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {[p.settings.githubRepo ? `GitHub: ${p.settings.githubRepo}` : null, p.settings.sentryProject ? `Sentry: ${p.settings.sentryProject}` : null, p.description || null]
                      .filter(Boolean)
                      .join(' · ') || 'Brak repozytorium'}
                  </p>
                </div>
                <code className="hidden text-xs text-subtle sm:block">{p.slug}</code>
                {isAdmin && <Pencil className="size-4 text-subtle" />}
              </>
            );
            return (
              <li key={p.id}>
                {isAdmin ? (
                  <button type="button" className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2" onClick={() => setEditing(p)}>
                    {content}
                  </button>
                ) : (
                  <div className="flex items-center gap-3 px-4 py-2.5">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
      <EditProjectDialog project={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function TokensPanel() {
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: coreKeys.tokens, queryFn: () => api.get<{ tokens: ApiTokenInfo[] }>('/api/me/tokens') });
  const [name, setName] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenInfo | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ token: string }>('/api/me/tokens', { name }),
    onSuccess: ({ token }) => {
      setCreated(token);
      setName('');
      void qc.invalidateQueries({ queryKey: coreKeys.tokens });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/api/me/tokens/${id}`),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: coreKeys.tokens });
    },
  });
  return (
    <Card>
      <CardHeader title="Tokeny API" description="Osobiste tokeny, np. dla serwera MCP Hive5 w Claude Code: Authorization: Bearer <token>." />
      <form
        className="flex flex-wrap gap-2 border-b border-border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nazwa, np. Laptop – Claude Code" className="max-w-sm flex-1" />
        <Button type="submit" variant="primary" disabled={!name.trim()} loading={create.isPending}>
          Utwórz token
        </Button>
      </form>
      <ul className="divide-y divide-border">
        {tokens.data?.tokens.map((t) => (
          <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
            <KeyRound className="size-4 text-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.name}</p>
              <p className="text-xs text-muted">
                Utworzono {new Date(t.createdAt).toLocaleDateString('pl-PL')} · {t.lastUsedAt ? `ostatnio ${new Date(t.lastUsedAt).toLocaleString('pl-PL')}` : 'nieużywany'}
              </p>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Unieważnij" onClick={() => setRevoking(t)}>
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
        {tokens.data?.tokens.length === 0 && <li className="p-4 text-sm text-muted">Brak tokenów.</li>}
      </ul>
      <Dialog open={created !== null} onClose={() => setCreated(null)} title="Nowy token" description="Skopiuj go teraz — nie będzie można go zobaczyć ponownie.">
        <div className="flex gap-2">
          <Input readOnly value={created ?? ''} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button onClick={() => void navigator.clipboard.writeText(created ?? '').then(() => toast.success('Skopiowano'))}>Kopiuj</Button>
        </div>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title="Unieważnić token?"
        description={`Aplikacje używające tokenu „${revoking?.name}” stracą dostęp.`}
        confirmLabel="Unieważnij"
      />
    </Card>
  );
}

function AppPanel() {
  const [changing, setChanging] = useState(false);
  const [checking, setChecking] = useState(false);
  const [splashSound, setSplashSound] = useSplashSound();
  const [channel, setChannel] = useUpdateChannel();
  const channelId = useId();
  async function checkUpdate() {
    setChecking(true);
    try {
      const update = await platform.checkForUpdate(channel);
      if (!update) toast.success('Masz najnowszą wersję');
      else
        toast.info(`Dostępna wersja ${update.version}`, {
          description: update.notes,
          action: {
            label: 'Zainstaluj i uruchom ponownie',
            onClick: () => void update.install().catch((err: unknown) => toast.error('Nie udało się zainstalować aktualizacji', { description: err instanceof Error ? err.message : String(err) })),
          },
        });
    } catch (err) {
      toast.error('Nie udało się sprawdzić aktualizacji', { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }
  if (changing) return <FirstRunPage initial={platform.serverUrl()} onDone={() => window.location.reload()} />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Aplikacja" description={platform.isNative ? 'Ustawienia aplikacji Hive5 na tym urządzeniu.' : 'Hive5 działa w przeglądarce.'} />
        <div className="space-y-4 p-4">
          {platform.isNative ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">Serwer</p>
                  <p className="truncate text-sm text-muted">{platform.serverUrl()}</p>
                </div>
                <Button variant="outline" onClick={() => setChanging(true)}>
                  Zmień serwer
                </Button>
              </div>
              {platform.kind === 'desktop' && (
                <>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">Dźwięk ekranu powitalnego</p>
                      <p className="text-sm text-muted">Brzęczenie pszczół przy uruchamianiu aplikacji.</p>
                    </div>
                    <Switch checked={splashSound} label={`Dźwięk ekranu powitalnego: ${splashSound ? 'wyłącz' : 'włącz'}`} onChange={setSplashSound} />
                  </div>
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <label htmlFor={channelId} className="text-sm font-medium">
                        Kanał aktualizacji
                      </label>
                      <p className="text-sm text-muted">Podgląd dostaje nowe wersje wcześniej, zanim trafią do wszystkich — mogą mieć błędy.</p>
                    </div>
                    <Select id={channelId} value={channel} onChange={(e) => setChannel(parseUpdateChannel(e.target.value))} className="w-40">
                      {UPDATE_CHANNELS.map((c) => (
                        <option key={c} value={c}>
                          {UPDATE_CHANNEL_LABEL[c]}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button variant="outline" icon={<Download className="size-4" />} loading={checking} onClick={checkUpdate}>
                    Sprawdź aktualizacje
                  </Button>
                </>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">Zainstaluj aplikację desktopową Hive5, aby dostawać powiadomienia systemowe i licznik nieprzeczytanych.</p>
          )}
        </div>
      </Card>
      <StatusBarSettingsCard />
    </div>
  );
}

type PanelGroup = 'account' | 'team' | 'agents' | 'integrations' | 'app';

const GROUP_LABEL: Record<PanelGroup, string> = { account: 'Twoje konto', team: 'Zespół', agents: 'Agenci', integrations: 'Integracje', app: 'Aplikacja' };
const GROUP_ORDER: PanelGroup[] = ['account', 'team', 'agents', 'integrations', 'app'];
/** where module sections go (by what people look for, not by which module adds them); unknown → Integracje */
const MODULE_GROUP: Record<string, PanelGroup> = { team: 'team', 'ai-accounts': 'agents', 'agents-autonomy': 'agents', devices: 'agents', a2a: 'agents', 'workflows-gate-rules': 'agents' };

interface PanelDef {
  id: string;
  label: string;
  icon: LucideIcon;
  group: PanelGroup;
  component: ComponentType;
}

/** Cards that modules put into a core tab (`WebModule.settingsCards`), in order. */
function SlotCards({ slot, minOrder = -Infinity, maxOrder = Infinity }: { slot: SettingsCardSlot; minOrder?: number; maxOrder?: number }) {
  const { hasRole } = useSession();
  const cards = settingsCardsFor(slot).filter((c) => c.order >= minOrder && c.order < maxOrder && (!c.minRole || hasRole(c.minRole)));
  return (
    <>
      {cards.map(({ id, component: C }) => (
        <SettingsCardBoundary key={id} id={id}>
          <C />
        </SettingsCardBoundary>
      ))}
    </>
  );
}

/** a core panel followed by the module cards of its slot (cards with order < 0 go first) */
function withSlot(slot: SettingsCardSlot, Core: ComponentType): ComponentType {
  return function SlottedPanel() {
    return (
      <div className="space-y-4">
        <SlotCards slot={slot} maxOrder={0} />
        <Core />
        <SlotCards slot={slot} minOrder={0} />
      </div>
    );
  };
}

function NotificationsPanel() {
  return (
    <div className="space-y-4">
      <NotificationKindsCard />
      <NotificationSoundCard />
      {/* module cards: per-channel levels, muted threads, reminders … */}
      <SlotCards slot="notifications" maxOrder={1000} />
      <DeviceNotificationsCard />
      <SlotCards slot="notifications" minOrder={1000} />
    </div>
  );
}

const CORE_PANELS: PanelDef[] = [
  { id: 'profile', label: 'Przegląd i profil', icon: UserIcon, group: 'account', component: withSlot('profile', ProfilePanel) },
  { id: 'appearance', label: 'Wygląd', icon: Palette, group: 'account', component: withSlot('appearance', AppearancePanel) },
  { id: 'notifications', label: 'Powiadomienia', icon: Bell, group: 'account', component: NotificationsPanel },
  { id: 'tokens', label: 'Tokeny API', icon: KeyRound, group: 'account', component: withSlot('tokens', TokensPanel) },
  { id: 'org', label: 'Członkowie', icon: Building2, group: 'team', component: OrgPanel },
  { id: 'projects', label: 'Projekty', icon: FolderKanban, group: 'team', component: ProjectsPanel },
  { id: 'app', label: 'Aplikacja', icon: MonitorSmartphone, group: 'app', component: withSlot('app', AppPanel) },
  { id: 'experimental', label: 'Eksperymentalne', icon: FlaskConical, group: 'app', component: withSlot('experimental', ExperimentalPanel) },
];

export function settingsPanelDefs(isAllowed: (role: OrgRole) => boolean): PanelDef[] {
  const modulePanels: PanelDef[] = settingsPanels
    .filter((p) => !p.minRole || isAllowed(p.minRole))
    .map((p) => ({ id: p.id, label: p.label, icon: p.icon ?? Palette, group: MODULE_GROUP[p.id] ?? 'integrations', component: p.component }));
  return [...CORE_PANELS, ...modulePanels].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

/** The open settings tab (`?tab=`, default: the first panel the user may see) and a setter. */
function useSettingsTab() {
  const { hasRole } = useSession();
  const panels = settingsPanelDefs(hasRole);
  const searchTab: unknown = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['tab'] as string | undefined });
  const navigate = useNavigate();
  const current = panels.find((p) => p.id === searchTab) ?? panels[0]!;
  const setTab = (id: string) => void navigate({ to: '/settings', search: { tab: id } as never, replace: true });
  return { panels, current, setTab };
}

/** The Settings section sidebar (PLQ-445): the settings tabs, grouped (Your account, Team …). */
export function SettingsSectionNav() {
  const { panels, current } = useSettingsTab();
  return (
    <>
      {GROUP_ORDER.map((group) => {
        const list = panels.filter((p) => p.group === group);
        if (!list.length) return null;
        return (
          <div key={group}>
            <SidebarHeading>{GROUP_LABEL[group]}</SidebarHeading>
            <div className="space-y-px">
              {list.map((p) => (
                <SidebarLink key={p.id} to="/settings" search={{ tab: p.id }} active={p.id === current.id} icon={<p.icon />} label={p.label} />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

/**
 * /settings: core panels + panels contributed by modules (AI accounts, Integrations …). Tab in `?tab=`.
 * Desktop: the tabs live in the section sidebar (`SettingsSectionNav`); phones and a hidden sidebar
 * get them as horizontal tabs above the panel.
 */
export function SettingsPage() {
  const { panels, current, setTab } = useSettingsTab();
  const sidebarOpen = useSectionSidebarOpen();
  const Panel = current.component;
  const items: TabItem[] = panels.map((p) => ({ id: p.id, label: p.label, icon: <p.icon /> }));
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Ustawienia" />
      <div className={cn('border-b border-border bg-surface px-2', sidebarOpen && 'md:hidden')}>
        <Tabs items={items} value={current.id} onChange={setTab} className="border-b-0" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
          <h2 className="mb-4 hidden text-base font-semibold md:block">{current.label}</h2>
          <OpenSection.Provider value={setTab}>
            <Panel key={current.id} />
          </OpenSection.Provider>
        </div>
      </div>
    </div>
  );
}

/** One broken module card must not take the whole settings page down. */
class SettingsCardBoundary extends Component<{ id: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[hive] settings card ${this.props.id} failed`, error, info.componentStack);
  }
  override render(): ReactNode {
    if (this.state.failed) return <Card className="p-4 text-sm text-muted">Nie udało się wyświetlić tej sekcji ustawień.</Card>;
    return this.props.children;
  }
}
