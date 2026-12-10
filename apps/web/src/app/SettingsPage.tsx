import { apiTokenCreatedResponseSchema, apiTokensResponseSchema, orgMembersResponseSchema } from '@hive/contracts';
import { createContext, useContext, useId, useState, type ComponentType } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Blocks,
  Bell,
  Building2,
  ChevronRight,
  FlaskConical,
  FolderKanban,
  KeyRound,
  MonitorSmartphone,
  Palette,
  Plus,
  RotateCcw,
  Trash2,
  User as UserIcon,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import { reopenOnboardingFlowPatch, type ApiTokenInfo, type OrgRole } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { useServerCapability } from '@/lib/server-contract';
import { Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, ListGroup, ListRow, ListSection, NavTabs, PageHeader, toast, type NavTabItem } from '@/ui';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf, settingsPanels } from './modules';
import { ModulesPanel } from './ModulesPanel';
import { useSession } from './session';
import { InviteDialog, PendingInvites } from './OrgInvites';
import { ExperimentalPanel } from './ExperimentalPanel';
import { OwnProfileCard } from './profile/OwnProfileCard';
import { formatDate, formatDateTime, lazyRecord, parseLocalePreference } from '@/lib/i18n';
import { settingsMessages } from './settings.messages';
import { AppearancePanel, LANGUAGES } from './settings/AppearancePanel';
import { AppPanel } from './settings/AppPanel';
import { MemberRow } from './settings/MemberRow';
import { ProjectsPanel } from './settings/ProjectsPanel';
import { NotificationsPanel, withSlot } from './settings/SlotCards';
import { useSettingsTab } from './settings/use-settings-tab';

const OpenSection = createContext<(id: string) => void>(() => {});

const SECTION_IDS = ['appearance', 'notifications', 'ai-accounts', 'devices', 'projects', 'org', 'team', 'tokens'] as const;
const SECTION_HINT: Readonly<Record<(typeof SECTION_IDS)[number], string>> = lazyRecord(SECTION_IDS, (id) => settingsMessages.t(`hint.${id}`));

function ProfilePanel() {
  const { projects, settings, updateSettings } = useSession();
  const [theme] = useTheme();
  const { t } = settingsMessages.useT();
  const openSection = useContext(OpenSection);
  const panels = useSettingsPanelDefs();
  const sections = SECTION_IDS.flatMap((id) => panels.filter((p) => p.id === id));
  const language = LANGUAGES.find((l) => l.id === (parseLocalePreference(settings.locale) ?? 'en'));
  const meta: Record<string, string | undefined> = {
    appearance: [t('meta.theme', { theme: t(`theme.${theme}`).toLowerCase() }), language && t('meta.language', { language: language.label() })].filter(Boolean).join(' · '),
    projects: projects.length ? t('projectsCount', { count: projects.length }) : undefined,
  };
  return (
    <div className="space-y-8">
      <OwnProfileCard />
      {sections.length > 0 && (
        <ListSection title={t('overview.title')}>
          <ListGroup>
            {sections.map((p) => (
              <ListRow
                key={p.id}
                onClick={() => openSection(p.id)}
                leading={<p.icon className="text-muted" aria-hidden />}
                title={p.label}
                description={SECTION_HINT[p.id as (typeof SECTION_IDS)[number]]}
                meta={
                  <>
                    {meta[p.id] && <span className="text-subtle tabular-nums">{meta[p.id]}</span>}
                    <ChevronRight className="size-4 text-subtle" aria-hidden />
                  </>
                }
              />
            ))}
          </ListGroup>
        </ListSection>
      )}
      <ListSection title={t('setup.title')}>
        <ListGroup>
          <ListRow
            onClick={() => void updateSettings(reopenOnboardingFlowPatch()).catch((err: unknown) => toast.error((err as Error).message))}
            leading={<RotateCcw className="text-muted" aria-hidden />}
            title={t('setup.rerun')}
            description={t('setup.rerunHint')}
            meta={<ChevronRight className="size-4 text-subtle" aria-hidden />}
          />
        </ListGroup>
      </ListSection>
    </div>
  );
}

function OrgPanel() {
  const { org, user, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const isOwner = hasRole('owner');
  const invitesSupported = useServerCapability('org-invites') !== false;
  const [inviting, setInviting] = useState(false);
  const members = useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema) });
  return (
    <div className="space-y-6">
      <ListSection
        title={org.name}
        description={isAdmin && invitesSupported ? settingsMessages.t('org.descriptionInvite') : settingsMessages.t('org.description')}
        actions={
          isAdmin &&
          invitesSupported && (
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              {settingsMessages.t('org.invite')}
            </Button>
          )
        }
      >
        <ListGroup aria-label={settingsMessages.t('org.members')}>
          {members.data?.members.map((m) => (
            <MemberRow key={m.userId} m={m} canEdit={isAdmin} isOwner={isOwner} canRemove={isAdmin && invitesSupported && m.userId !== user.id && (isOwner || m.role !== 'owner')} />
          ))}
        </ListGroup>
      </ListSection>
      {isAdmin && invitesSupported && <PendingInvites orgId={org.id} orgName={org.name} />}
      {isAdmin && invitesSupported && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </div>
  );
}

function TokensPanel() {
  const qc = useQueryClient();
  const { t } = settingsMessages.useT();
  const tokens = useQuery({ queryKey: coreKeys.tokens, queryFn: () => api.get('/api/me/tokens', apiTokensResponseSchema) });
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenInfo | null>(null);
  const formId = useId();
  const create = useMutation({
    mutationFn: () => api.post('/api/me/tokens', { name: name.trim() }, apiTokenCreatedResponseSchema),
    onSuccess: ({ token }) => {
      setCreating(false);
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
  const openCreate = () => {
    create.reset();
    setCreating(true);
  };
  const createButton = (
    <Button variant="primary" icon={<Plus className="size-4" />} onClick={openCreate}>
      {t('tokens.create')}
    </Button>
  );
  const list = tokens.data?.tokens ?? [];
  return (
    <ListSection title={t('tokens.title')} description={t('tokens.description')} actions={list.length > 0 && createButton}>
      {tokens.data?.tokens.length === 0 ? (
        <ListEmpty action={createButton}>{t('tokens.empty')}</ListEmpty>
      ) : (
        list.length > 0 && (
          <ListGroup aria-label={t('tokens.title')}>
            {list.map((tk) => (
              <ListRow
                key={tk.id}
                leading={<KeyRound className="text-muted" aria-hidden />}
                title={tk.name}
                description={`${t('tokens.created', { date: formatDate(tk.createdAt) })} · ${tk.lastUsedAt ? t('tokens.lastUsed', { date: formatDateTime(tk.lastUsedAt) }) : t('tokens.unused')}`}
                actions={
                  <Button variant="ghost" size="icon" aria-label={t('tokens.revoke')} title={t('tokens.revoke')} onClick={() => setRevoking(tk)}>
                    <Trash2 className="size-4" />
                  </Button>
                }
              />
            ))}
          </ListGroup>
        )
      )}
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        persistent={create.isPending}
        title={t('tokens.createTitle')}
        description={t('tokens.description')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)} disabled={create.isPending}>
              {t('tokens.cancel')}
            </Button>
            <Button type="submit" form={formId} variant="primary" disabled={!name.trim()} loading={create.isPending}>
              {t('tokens.create')}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label={t('tokens.name')} error={create.isError ? (create.error as Error).message : undefined}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('tokens.namePlaceholder')} maxLength={80} data-autofocus />}
          </Field>
        </form>
      </Dialog>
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
    </ListSection>
  );
}

type PanelGroup = 'account' | 'team' | 'agents' | 'integrations' | 'app';

const GROUP_ORDER: PanelGroup[] = ['account', 'team', 'agents', 'integrations', 'app'];
const GROUP_LABEL: Readonly<Record<PanelGroup, string>> = lazyRecord(GROUP_ORDER, (g) => settingsMessages.t(`group.${g}`));
const MODULE_GROUP: Record<string, PanelGroup> = {
  team: 'team',
  'ai-accounts': 'agents',
  'agents-run-end': 'agents',
  'agents-autonomy': 'agents',
  'agents-chain-brake': 'agents',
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

type CorePanelId = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'org' | 'projects' | 'modules' | 'app' | 'experimental';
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
  core('modules', Blocks, 'team', ModulesPanel),
  core('app', MonitorSmartphone, 'app', withSlot('app', AppPanel)),
  core('experimental', FlaskConical, 'app', withSlot('experimental', ExperimentalPanel)),
];

export function settingsPanelDefs(isAllowed: (role: OrgRole) => boolean, opts: { modules?: boolean; off?: ReadonlySet<string> } = {}): PanelDef[] {
  const corePanels = CORE_PANELS.filter((p) => p.id !== 'modules' || (opts.modules && isAllowed('admin')));
  const modulePanels: PanelDef[] = settingsPanels
    .filter((p) => (!p.minRole || isAllowed(p.minRole)) && !opts.off?.has(moduleOf(p) ?? ''))
    .map((p) => ({ id: p.id, label: p.label, icon: p.icon ?? Palette, group: MODULE_GROUP[p.id] ?? 'integrations', component: p.component }));
  return [...corePanels, ...modulePanels].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

function useSettingsPanelDefs(): PanelDef[] {
  const { hasRole } = useSession();
  const off = useModulesOff();
  const modules = useServerCapability('org-modules') === true;
  return settingsPanelDefs(hasRole, { modules, off });
}

export function SettingsPage() {
  const panels = useSettingsPanelDefs();
  const { current, setTab } = useSettingsTab(panels);
  const Panel = current.component;
  const groups = GROUP_ORDER.map((group) => ({ group, list: panels.filter((p) => p.group === group) })).filter((g) => g.list.length > 0);
  const inGroup = groups.find((g) => g.group === current.group)?.list ?? [];
  const groupTabs: NavTabItem<PanelGroup>[] = groups.map(({ group, list }) => ({ id: group, label: GROUP_LABEL[group], to: '/settings', search: { tab: list[0]!.id } }));
  const panelTabs: NavTabItem[] = inGroup.map((p) => ({ id: p.id, label: p.label, icon: <p.icon />, to: '/settings', search: { tab: p.id } }));
  return (
    <div className="flex h-full flex-col">
      <PageHeader width="narrow" title={settingsMessages.t('title')} />
      <NavTabs<PanelGroup> width="narrow" label={settingsMessages.t('title')} value={current.group} items={groupTabs} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
          {panelTabs.length > 1 ? (
            <NavTabs variant="pill" className="mb-5" label={GROUP_LABEL[current.group]} value={current.id} items={panelTabs} />
          ) : (
            <h2 className="mb-4 text-base font-semibold">{current.label}</h2>
          )}
          <OpenSection.Provider value={setTab}>
            <Panel key={current.id} />
          </OpenSection.Provider>
        </div>
      </div>
    </div>
  );
}
