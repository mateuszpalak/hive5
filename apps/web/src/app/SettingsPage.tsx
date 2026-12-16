import { apiTokenCreatedSchema, apiTokensResponseSchema, orgMembersResponseSchema, errorMessage } from '@hive/contracts';
import { createContext, useContext, useId, useState, type ComponentType } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Globe, KeyRound, Plus, RotateCcw, Trash2, User as UserIcon, Users, UserPlus } from 'lucide-react';
import { reopenOnboardingFlowPatch, type ApiTokenInfo } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { useServerCapability } from '@/lib/server-contract';
import { Badge, BoxedListSections, Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, ListGroup, ListRow, ListSection, NavTabs, toast, type NavTabItem } from '@/ui';
import type { SettingsGroup, SettingsScope } from '@/module-api';
import { ModulesPanel } from './ModulesPanel';
import { useSession } from './session';
import { InviteDialog, PendingInvites } from './OrgInvites';
import { ExperimentalPanel } from './ExperimentalPanel';
import { OwnProfileCard } from './profile/OwnProfileCard';
import { formatDate, formatDateTime, parseLocalePreference } from '@/lib/i18n';
import { settingsMessages } from './settings.messages';
import { AppearancePanel, LANGUAGES } from './settings/AppearancePanel';
import { AppPanel } from './settings/AppPanel';
import { MemberRow } from './settings/MemberRow';
import { ProjectsPanel } from './settings/ProjectsPanel';
import { NotificationsPanel, withSlot } from './settings/SlotCards';
import { useSettingsTab } from './settings/use-settings-tab';
import { SettingsHeaderSlot, SettingsPageAction } from './settings/header-actions';
import { GROUP_LABEL, GROUP_ORDER, useSettingsPanelInfos, type CorePanelId, type SettingsPanelInfo } from './settings/panels';

const OpenSection = createContext<(id: string) => void>(() => {});

function ProfilePanel() {
  const { projects, settings, updateSettings } = useSession();
  const [theme] = useTheme();
  const { t } = settingsMessages.useT();
  const openSection = useContext(OpenSection);
  const panels = useSettingsPanelInfos().filter((p) => p.id !== 'profile');
  const language = LANGUAGES.find((l) => l.id === (parseLocalePreference(settings.locale) ?? 'en'));
  const meta: Record<string, string | undefined> = {
    appearance: [t('meta.theme', { theme: t(`theme.${theme}`).toLowerCase() }), language && t('meta.language', { language: language.label() })].filter(Boolean).join(' · '),
    projects: projects.length ? t('projectsCount', { count: projects.length }) : undefined,
  };
  return (
    <div className="space-y-5">
      <OwnProfileCard />
      {GROUP_ORDER.map((group) => {
        const list = panels.filter((p) => p.group === group);
        return (
          list.length > 0 && (
            <ListSection key={group} title={GROUP_LABEL[group]}>
              <ListGroup>
                {list.map((p) => (
                  <ListRow
                    key={p.id}
                    onClick={() => openSection(p.id)}
                    leading={<p.icon className="text-muted" aria-hidden />}
                    title={p.label}
                    description={p.hint}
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
          )
        );
      })}
      <ListSection title={t('setup.title')}>
        <ListGroup>
          <ListRow
            onClick={() => void updateSettings(reopenOnboardingFlowPatch()).catch((err: unknown) => toast.error(errorMessage(err)))}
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
    <div className="space-y-5">
      <ListSection
        title={
          <>
            {org.name}
            {members.data && <span className="text-xs font-normal text-subtle tabular-nums">{settingsMessages.t('org.memberCount', { count: members.data.members.length })}</span>}
          </>
        }
        description={isAdmin && invitesSupported ? settingsMessages.t('org.descriptionInvite') : settingsMessages.t('org.description')}
      >
        {isAdmin && invitesSupported && (
          <SettingsPageAction>
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              {settingsMessages.t('org.invite')}
            </Button>
          </SettingsPageAction>
        )}
        <ListGroup aria-label={settingsMessages.t('org.members')}>
          {members.data?.members.map((m) => (
            <MemberRow
              key={m.userId}
              m={m}
              canEdit={isAdmin}
              isOwner={isOwner}
              canRemove={isAdmin && invitesSupported && m.userId !== user.id && (isOwner || m.role !== 'owner')}
              removeSlot={isAdmin && invitesSupported}
            />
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
    mutationFn: () => api.post('/api/me/tokens', { name: name.trim() }, apiTokenCreatedSchema),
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
  const list = tokens.data?.tokens ?? [];
  return (
    <ListSection title={t('tokens.title')} description={t('tokens.description')}>
      <SettingsPageAction>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={openCreate}>
          {t('tokens.create')}
        </Button>
      </SettingsPageAction>
      {tokens.data?.tokens.length === 0 ? (
        <ListEmpty icon={<KeyRound />} title={t('tokens.emptyTitle')}>
          {t('tokens.empty')}
        </ListEmpty>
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
          <Field label={t('tokens.name')} error={create.isError ? errorMessage(create.error) : undefined}>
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

const CORE_COMPONENTS: Readonly<Record<CorePanelId, ComponentType>> = {
  profile: withSlot('profile', ProfilePanel),
  appearance: withSlot('appearance', AppearancePanel),
  notifications: NotificationsPanel,
  tokens: withSlot('tokens', TokensPanel),
  org: OrgPanel,
  projects: ProjectsPanel,
  modules: ModulesPanel,
  app: withSlot('app', AppPanel),
  experimental: withSlot('experimental', ExperimentalPanel),
};

const panelComponent = (p: SettingsPanelInfo): ComponentType => p.component ?? CORE_COMPONENTS[p.id as CorePanelId];

const SCOPE_ICON: Readonly<Record<SettingsScope, typeof UserIcon>> = { personal: UserIcon, org: Users, mixed: Globe };

function ScopeChip({ scope }: { scope: SettingsScope }) {
  const Icon = SCOPE_ICON[scope];
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <Badge tone="neutral">
        <Icon aria-hidden />
        {settingsMessages.t(`scope.${scope}`)}
      </Badge>
      <span className="text-pretty">{settingsMessages.t(`scopeHint.${scope}`)}</span>
    </p>
  );
}

export function SettingsPage() {
  const panels = useSettingsPanelInfos();
  const { current, setTab } = useSettingsTab(panels);
  const Panel = panelComponent(current);
  const groups = GROUP_ORDER.map((group) => ({ group, list: panels.filter((p) => p.group === group) })).filter((g) => g.list.length > 0);
  const inGroup = groups.find((g) => g.group === current.group)?.list ?? [];
  const groupTabs: NavTabItem<SettingsGroup>[] = groups.map(({ group, list }) => ({ id: group, label: GROUP_LABEL[group], to: '/settings', search: { tab: list[0]!.id } }));
  const panelTabs: NavTabItem[] = inGroup.map((p) => ({ id: p.id, label: p.label, to: '/settings', search: { tab: p.id } }));
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  return (
    <div className="h-full overflow-y-auto">
      <div className="w-full max-w-195 px-4 pt-4 pb-10 sm:px-6 sm:pt-6 lg:px-12 lg:pt-7">
        <div className="-mx-4 mb-4 space-y-3 sm:-mx-6 md:hidden">
          <NavTabs<SettingsGroup> width="full" label={settingsMessages.t('title')} value={current.group} items={groupTabs} />
          {panelTabs.length > 1 && <NavTabs variant="pill" width="full" className="px-4 sm:px-6" label={GROUP_LABEL[current.group]} value={current.id} items={panelTabs} />}
        </div>
        <header className="mb-5 space-y-2">
          <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1 basis-64">
              <h1 className="text-lg font-semibold tracking-tight text-ink sm:text-[22px] sm:leading-[30px]">{current.label}</h1>
              <p className="mt-0.5 text-sm text-pretty text-muted">{current.hint}</p>
            </div>
            <div ref={setActionSlot} data-settings-header-actions className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden sm:pt-0.5" />
          </div>
          <div data-settings-scope={current.scope}>
            <ScopeChip scope={current.scope} />
          </div>
        </header>
        <BoxedListSections>
          <OpenSection.Provider value={setTab}>
            <SettingsHeaderSlot value={actionSlot}>
              <Panel key={current.id} />
            </SettingsHeaderSlot>
          </OpenSection.Provider>
        </BoxedListSections>
      </div>
    </div>
  );
}
