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
  Languages,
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
import { formatDate, formatDateTime, lazyRecord, parseLocalePreference, type LocalePreference } from '@/lib/i18n';
import { settingsMessages } from './settings.messages';

const ROLE_LABEL: Readonly<Record<OrgRole, string>> = lazyRecord(['owner', 'admin', 'member'], (r) => settingsMessages.t(`role.${r}`));

/** switches the settings section (the landing page links to the others) */
const OpenSection = createContext<(id: string) => void>(() => {});

const THEMES: { id: ThemePreference; icon: LucideIcon }[] = [
  { id: 'system', icon: Monitor },
  { id: 'light', icon: Sun },
  { id: 'dark', icon: Moon },
];

/** PLQ-478: language names are shown in their own language; „System” in the active one */
const LANGUAGES: { id: LocalePreference; label: () => string; icon: LucideIcon }[] = [
  { id: 'en', label: () => 'English', icon: Languages },
  { id: 'pl', label: () => 'Polski', icon: Languages },
  { id: 'system', label: () => settingsMessages.t('language.system'), icon: Monitor },
];

/** what each section is for; the landing page lists the ones this person can open, in this order */
const SECTION_IDS = ['appearance', 'notifications', 'ai-accounts', 'devices', 'projects', 'org', 'team', 'tokens'] as const;
const SECTION_HINT: Readonly<Record<(typeof SECTION_IDS)[number], string>> = lazyRecord(SECTION_IDS, (id) => settingsMessages.t(`hint.${id}`));

/** light / dark / follow the system: only in Appearance (the overview shows the current choice and links here) */
function ThemePicker() {
  const { updateSettings } = useSession();
  const [theme, setTheme] = useTheme();
  const { t } = settingsMessages.useT();
  const id = useId();
  return (
    <>
      <span id={id} className="text-sm font-medium">
        {t('theme.label')}
      </span>
      <div role="radiogroup" aria-labelledby={id} className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
        {THEMES.map((th) => (
          <button
            key={th.id}
            type="button"
            role="radio"
            aria-checked={theme === th.id}
            onClick={() => {
              setTheme(th.id);
              void updateSettings({ theme: th.id });
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors [&>svg]:size-4',
              theme === th.id ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
            )}
          >
            <th.icon aria-hidden />
            {t(`theme.${th.id}`)}
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * PLQ-478: English / Polski / System. Saved in the person's settings on the server (all their
 * devices follow it, `useSyncedLocale` in the shell applies it); the app switches without a reload.
 */
function LanguagePicker() {
  const { settings, updateSettings } = useSession();
  const { t } = settingsMessages.useT();
  const current = parseLocalePreference(settings.locale) ?? 'en';
  const id = useId();
  const hintId = useId();
  return (
    <>
      <span className="min-w-0">
        <span id={id} className="block text-sm font-medium">
          {t('language.label')}
        </span>
        <span id={hintId} className="block text-xs text-muted">
          {t('language.hint')}
        </span>
      </span>
      <div role="radiogroup" aria-labelledby={id} aria-describedby={hintId} className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
        {LANGUAGES.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={current === l.id}
            lang={l.id === 'system' ? undefined : l.id}
            onClick={() => void updateSettings({ locale: l.id })}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors [&>svg]:size-4',
              current === l.id ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
            )}
          >
            <l.icon aria-hidden />
            {l.label()}
          </button>
        ))}
      </div>
    </>
  );
}

/** Appearance: the app theme and language here, the chat look from the chat module (`appearance` slot) */
function AppearancePanel() {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <ThemePicker />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
        <LanguagePicker />
      </div>
    </Card>
  );
}

function ProfilePanel() {
  const { projects, hasRole, settings } = useSession();
  const [theme] = useTheme();
  const { t } = settingsMessages.useT();
  const openSection = useContext(OpenSection);
  const panels = settingsPanelDefs(hasRole);
  const sections = SECTION_IDS.flatMap((id) => panels.filter((p) => p.id === id)); // in SECTION_IDS order
  const language = LANGUAGES.find((l) => l.id === (parseLocalePreference(settings.locale) ?? 'en'));
  const meta: Record<string, string | undefined> = {
    appearance: [t('meta.theme', { theme: t(`theme.${theme}`).toLowerCase() }), language && t('meta.language', { language: language.label() })].filter(Boolean).join(' · '),
    projects: projects.length ? t('projectsCount', { count: projects.length }) : undefined,
  };
  return (
    <div className="space-y-4">
      <OwnProfileCard />
      {sections.length > 0 && (
        <Card>
          <CardHeader title={t('overview.title')} />
          <ul className="divide-y divide-border">
            {sections.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => openSection(p.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2">
                  <p.icon className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{p.label}</span>
                    <span className="block truncate text-xs text-muted">{SECTION_HINT[p.id as (typeof SECTION_IDS)[number]]}</span>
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
    onError: (err) => toast.error(settingsMessages.t('member.removeFailed'), { description: (err as Error).message }),
  });
  const change = useMutation({
    mutationFn: (role: OrgRole) => api.patch(`/api/orgs/${org.id}/members/${m.userId}`, { role }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) }),
    onError: (err) => toast.error(settingsMessages.t('org.roleFailed'), { description: (err as Error).message }),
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
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={settingsMessages.t('member.removeLabel', { name: m.user.name })}
          title={settingsMessages.t('member.removeHint')}
          onClick={() => setRemoving(true)}
        >
          <UserMinus className="size-4" />
        </Button>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        danger
        title={settingsMessages.t('member.removeTitle', { name: m.user.name })}
        description={settingsMessages.t('member.removeDescription')}
        confirmLabel={settingsMessages.t('member.remove')}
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
        description={isAdmin && invitesSupported ? settingsMessages.t('org.descriptionInvite') : settingsMessages.t('org.description')}
        actions={
          isAdmin &&
          invitesSupported && (
            <Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              {settingsMessages.t('org.invite')}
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
  const { t } = settingsMessages.useT();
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
        title={t('projects.title')}
        description={isAdmin ? t('projects.description') : undefined}
        actions={
          isAdmin && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowArchived((v) => !v)}>
                {showArchived ? t('projects.hideArchived') : t('projects.showArchived')}
              </Button>
              <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                {t('projects.new')}
              </Button>
            </div>
          )
        }
      />
      {list.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t('projects.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((p) => {
            const content = (
              <>
                <FolderKanban className="size-4 shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {p.name}
                    {p.archivedAt && <Badge>{t('projects.archived')}</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {[p.settings.githubRepo ? `GitHub: ${p.settings.githubRepo}` : null, p.settings.sentryProject ? `Sentry: ${p.settings.sentryProject}` : null, p.description || null]
                      .filter(Boolean)
                      .join(' · ') || t('projects.noRepo')}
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
  const { t } = settingsMessages.useT();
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
      <CardHeader title={t('tokens.title')} description={t('tokens.description')} />
      <form
        className="flex flex-wrap gap-2 border-b border-border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('tokens.namePlaceholder')} className="max-w-sm flex-1" />
        <Button type="submit" variant="primary" disabled={!name.trim()} loading={create.isPending}>
          {t('tokens.create')}
        </Button>
      </form>
      <ul className="divide-y divide-border">
        {tokens.data?.tokens.map((tk) => (
          <li key={tk.id} className="flex items-center gap-3 px-4 py-2.5">
            <KeyRound className="size-4 text-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{tk.name}</p>
              <p className="text-xs text-muted">
                {t('tokens.created', { date: formatDate(tk.createdAt) })} · {tk.lastUsedAt ? t('tokens.lastUsed', { date: formatDateTime(tk.lastUsedAt) }) : t('tokens.unused')}
              </p>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label={t('tokens.revoke')} onClick={() => setRevoking(tk)}>
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
        {tokens.data?.tokens.length === 0 && <li className="p-4 text-sm text-muted">{t('tokens.empty')}</li>}
      </ul>
      <Dialog open={created !== null} onClose={() => setCreated(null)} title={t('tokens.newTitle')} description={t('tokens.newDescription')}>
        <div className="flex gap-2">
          <Input readOnly value={created ?? ''} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button onClick={() => void navigator.clipboard.writeText(created ?? '').then(() => toast.success(t('tokens.copied')))}>{t('tokens.copy')}</Button>
        </div>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title={t('tokens.revokeConfirm')}
        description={t('tokens.revokeBody', { name: revoking?.name ?? '' })}
        confirmLabel={t('tokens.revoke')}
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
  const { t } = settingsMessages.useT();
  async function checkUpdate() {
    setChecking(true);
    try {
      const update = await platform.checkForUpdate(channel);
      if (!update) toast.success(t('app.upToDate'));
      else
        toast.info(t('app.available', { version: update.version }), {
          description: update.notes,
          action: {
            label: t('app.install'),
            onClick: () => void update.install().catch((err: unknown) => toast.error(t('app.installFailed'), { description: err instanceof Error ? err.message : String(err) })),
          },
        });
    } catch (err) {
      toast.error(t('app.checkFailed'), { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }
  if (changing) return <FirstRunPage initial={platform.serverUrl()} onCancel={() => setChanging(false)} onDone={() => window.location.reload()} />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('app.title')} description={platform.isNative ? t('app.descriptionNative') : t('app.descriptionWeb')} />
        <div className="space-y-4 p-4">
          {platform.isNative ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{t('app.server')}</p>
                  <p className="truncate text-sm text-muted">{platform.serverUrl()}</p>
                </div>
                <Button variant="outline" onClick={() => setChanging(true)}>
                  {t('app.changeServer')}
                </Button>
              </div>
              {platform.kind === 'desktop' && (
                <>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{t('app.splashSound')}</p>
                      <p className="text-sm text-muted">{t('app.splashSoundBody')}</p>
                    </div>
                    <Switch checked={splashSound} label={t('app.splashSoundToggle', { action: splashSound ? t('turnOff') : t('turnOn') })} onChange={setSplashSound} />
                  </div>
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <label htmlFor={channelId} className="text-sm font-medium">
                        {t('app.channel')}
                      </label>
                      <p className="text-sm text-muted">{t('app.channelBody')}</p>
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
                    {t('app.check')}
                  </Button>
                </>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">{t('app.installDesktop')}</p>
          )}
        </div>
      </Card>
      <StatusBarSettingsCard />
    </div>
  );
}

type PanelGroup = 'account' | 'team' | 'agents' | 'integrations' | 'app';

const GROUP_ORDER: PanelGroup[] = ['account', 'team', 'agents', 'integrations', 'app'];
const GROUP_LABEL: Readonly<Record<PanelGroup, string>> = lazyRecord(GROUP_ORDER, (g) => settingsMessages.t(`group.${g}`));
/** where module sections go (by what people look for, not by which module adds them); unknown → Integracje */
const MODULE_GROUP: Record<string, PanelGroup> = {
  team: 'team',
  'ai-accounts': 'agents',
  'agents-autonomy': 'agents',
  'agents-network': 'agents',
  devices: 'agents',
  a2a: 'agents',
  'workflows-gate-rules': 'agents',
};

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

type CorePanelId = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'org' | 'projects' | 'app' | 'experimental';
/** a core panel; its label is translated when read */
const core = (id: CorePanelId, icon: LucideIcon, group: PanelGroup, component: ComponentType): PanelDef => ({
  id,
  get label() {
    return settingsMessages.t(`panel.${id}`);
  },
  icon,
  group,
  component,
});

const CORE_PANELS: PanelDef[] = [
  core('profile', UserIcon, 'account', withSlot('profile', ProfilePanel)),
  core('appearance', Palette, 'account', withSlot('appearance', AppearancePanel)),
  core('notifications', Bell, 'account', NotificationsPanel),
  core('tokens', KeyRound, 'account', withSlot('tokens', TokensPanel)),
  core('org', Building2, 'team', OrgPanel),
  core('projects', FolderKanban, 'team', ProjectsPanel),
  core('app', MonitorSmartphone, 'app', withSlot('app', AppPanel)),
  core('experimental', FlaskConical, 'app', withSlot('experimental', ExperimentalPanel)),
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
      <PageHeader title={settingsMessages.t('title')} />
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
    if (this.state.failed) return <Card className="p-4 text-sm text-muted">{settingsMessages.t('cardFailed')}</Card>;
    return this.props.children;
  }
}
