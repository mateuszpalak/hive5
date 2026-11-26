import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Download, FlaskConical, FolderKanban, KeyRound, MonitorSmartphone, Palette, Pencil, Plus, Trash2, User as UserIcon } from 'lucide-react';
import type { ApiTokenInfo, OrgMembersResponse, OrgRole, Project, ProjectsResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { usePresence } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { platform } from '@/platform';
import { Avatar, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, PageHeader, Select, Tabs, toast, type TabItem } from '@/ui';
import { settingsPanels } from './modules';
import { useSession } from './session';
import { CreateProjectDialog } from './Sidebar';
import { EditProjectDialog } from './EditProjectDialog';
import { FirstRunPage } from './FirstRunPage';
import { ExperimentalPanel } from './ExperimentalPanel';

const ROLE_LABEL: Record<OrgRole, string> = { owner: 'Właściciel', admin: 'Administrator', member: 'Członek' };

function ProfilePanel() {
  const { user, updateSettings } = useSession();
  const [theme, setTheme] = useTheme();
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Profil" description="Dane z konta Google." />
        <div className="flex items-center gap-4 p-4">
          <Avatar name={user.name} src={user.avatarUrl} size="lg" />
          <div>
            <p className="font-medium">{user.name}</p>
            <p className="text-sm text-muted">{user.email}</p>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Wygląd" />
        <div className="p-4">
          <Field label="Motyw">
            {(p) => (
              <Select
                {...p}
                value={theme}
                onChange={(e) => {
                  const v = e.target.value as typeof theme;
                  setTheme(v);
                  void updateSettings({ theme: v });
                }}
                className="max-w-xs"
              >
                <option value="system">Systemowy</option>
                <option value="light">Jasny</option>
                <option value="dark">Ciemny</option>
              </Select>
            )}
          </Field>
        </div>
      </Card>
    </div>
  );
}

function MemberRow({ m, canEdit, isOwner }: { m: OrgMembersResponse['members'][number]; canEdit: boolean; isOwner: boolean }) {
  const presence = usePresence(m.userId);
  const { org } = useSession();
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (role: OrgRole) => api.patch(`/api/orgs/${org.id}/members/${m.userId}`, { role }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) }),
    onError: (err) => toast.error('Nie udało się zmienić roli', { description: (err as Error).message }),
  });
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <Avatar name={m.user.name} src={m.user.avatarUrl} size="sm" status={presence} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{m.user.name}</p>
        <p className="truncate text-xs text-muted">{m.user.email}</p>
      </div>
      {canEdit && (isOwner || m.role !== 'owner') ? (
        <Select value={m.role} onChange={(e) => change.mutate(e.target.value as OrgRole)} className="w-40" disabled={change.isPending}>
          <option value="member">{ROLE_LABEL.member}</option>
          <option value="admin">{ROLE_LABEL.admin}</option>
          {isOwner && <option value="owner">{ROLE_LABEL.owner}</option>}
        </Select>
      ) : (
        <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
      )}
    </li>
  );
}

function OrgPanel() {
  const { org, hasRole } = useSession();
  const members = useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`) });
  return (
    <Card>
      <CardHeader title={org.name} description="Członkowie organizacji. Nowe osoby dołączają po pierwszym zalogowaniu (lista dozwolonych na serwerze)." />
      <ul className="divide-y divide-border">
        {members.data?.members.map((m) => <MemberRow key={m.userId} m={m} canEdit={hasRole('admin')} isOwner={hasRole('owner')} />)}
      </ul>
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
        description={isAdmin ? 'Repozytorium GitHub, mapowania Linear i Sentry oraz archiwizacja — kliknij projekt, aby edytować.' : undefined}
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
                    {[p.settings.githubRepo ? `GitHub: ${p.settings.githubRepo}` : null, p.settings.sentryProject ? `Sentry: ${p.settings.sentryProject}` : null, p.description || null].filter(Boolean).join(' · ') ||
                      'Brak repozytorium'}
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
  async function checkUpdate() {
    setChecking(true);
    try {
      const update = await platform.checkForUpdate();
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
              <Button variant="outline" icon={<Download className="size-4" />} loading={checking} onClick={checkUpdate}>
                Sprawdź aktualizacje
              </Button>
            )}
          </>
        ) : (
          <p className="text-sm text-muted">Zainstaluj aplikację desktopową Hive5, aby dostawać powiadomienia systemowe i licznik nieprzeczytanych.</p>
        )}
      </div>
    </Card>
  );
}

const CORE_PANELS = [
  { id: 'profile', label: 'Profil', icon: UserIcon, component: ProfilePanel },
  { id: 'org', label: 'Organizacja', icon: Building2, component: OrgPanel },
  { id: 'projects', label: 'Projekty', icon: FolderKanban, component: ProjectsPanel },
  { id: 'tokens', label: 'Tokeny API', icon: KeyRound, component: TokensPanel },
  { id: 'app', label: 'Aplikacja', icon: MonitorSmartphone, component: AppPanel },
  { id: 'experimental', label: 'Eksperymentalne', icon: FlaskConical, component: ExperimentalPanel },
];

/** /settings — core panels + panels contributed by modules (Konta AI, Integracje …). */
export function SettingsPage() {
  const { hasRole } = useSession();
  const panels = [
    ...CORE_PANELS.slice(0, 1),
    ...settingsPanels.filter((p) => !p.minRole || hasRole(p.minRole)).map((p) => ({ id: p.id, label: p.label, icon: p.icon ?? Palette, component: p.component })),
    ...CORE_PANELS.slice(1),
  ];
  const initial = new URLSearchParams(window.location.search).get('tab');
  const [tab, setTab] = useState(panels.some((p) => p.id === initial) ? initial! : panels[0]!.id);
  const Panel = panels.find((p) => p.id === tab)?.component ?? ProfilePanel;
  const items: TabItem[] = panels.map((p) => ({ id: p.id, label: p.label, icon: <p.icon /> }));
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Ustawienia" />
      <div className="border-b border-border bg-surface px-2 sm:px-4">
        <Tabs
          items={items}
          value={tab}
          onChange={(id) => {
            setTab(id);
            const url = new URL(window.location.href);
            url.searchParams.set('tab', id);
            window.history.replaceState(window.history.state, '', url);
          }}
          className="border-b-0"
        />
      </div>
      <div className="mx-auto w-full max-w-3xl flex-1 p-4 sm:p-6">
        <Panel />
      </div>
    </div>
  );
}
