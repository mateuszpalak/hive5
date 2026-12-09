import { meResponseSchema } from '@hive/contracts';
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Me, OrgWithRole, Project, ProjectsResponse, User, UserSettings } from '@hive/contracts';
import { roleAtLeast, type OrgRole } from '@hive/contracts';
import { api, ApiError, onUnauthorized, setApiOrg } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { useWsEvent } from '@/lib/hooks';
import { switchOrg } from './org-switch';

export interface SessionValue {
  me: Me;
  user: User;
  settings: UserSettings;
  /** current org (selected in the sidebar) */
  org: OrgWithRole;
  orgs: OrgWithRole[];
  projects: Project[];
  /** D76: the project list has loaded (an empty `projects` then really means "no project") */
  projectsReady: boolean;
  /** current project or null = all projects */
  project: Project | null;
  setOrg(orgId: string): void;
  setProject(projectId: string | null): void;
  updateSettings(patch: Partial<UserSettings> & Record<string, unknown>): Promise<void>;
  hasRole(role: OrgRole): boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

/** Current user, org and project. Only available inside the authenticated shell. */
export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession() outside SessionProvider');
  return v;
}

/** Fetch /api/me; resolves to null when not signed in. */
export function useMeQuery() {
  return useQuery({
    queryKey: coreKeys.me,
    queryFn: async () => {
      try {
        return await api.get('/api/me', meResponseSchema, { noOrg: true });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'unauthorized') return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const org = me.orgs.find((o) => o.id === me.settings.currentOrgId) ?? me.orgs[0]!;
  setApiOrg(org.id); // synchronously, before children fire queries

  useEffect(() => onUnauthorized(() => qc.setQueryData(coreKeys.me, null)), [qc]);

  const projectsQuery = useQuery({
    queryKey: coreKeys.projects(org.id),
    queryFn: () => api.get<ProjectsResponse>('/api/projects'),
  });
  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data]);
  const project = projects.find((p) => p.id === me.settings.currentProjectId) ?? null;

  const settingsMutation = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch<{ settings: UserSettings }>('/api/me/settings', patch),
    onMutate: (patch) => {
      qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, settings: { ...prev.settings, ...patch } as UserSettings } : prev));
    },
    onSuccess: ({ settings }) => qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, settings } : prev)),
  });

  useWsEvent('project.created', () => void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) }));
  useWsEvent('project.updated', () => void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) }));
  // PLQ-631 (D89): an admin deleted an archived project; its tasks, documents and links are gone too
  useWsEvent('project.deleted', ({ orgId }) => {
    if (orgId === org.id) void qc.invalidateQueries();
  });
  useWsEvent('org.member.updated', () => void qc.invalidateQueries({ queryKey: coreKeys.me }));
  // PLQ-477: people joining (accepted invite), leaving, and invite changes
  useWsEvent('org.member.added', ({ member }) => {
    if (member.orgId === org.id) void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
  });
  useWsEvent('org.member.removed', ({ orgId }) => {
    if (orgId === org.id) void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
  });
  useWsEvent('org.invites.changed', ({ orgId }) => {
    if (orgId === org.id) void qc.invalidateQueries({ queryKey: coreKeys.invites(org.id) });
  });
  // settings changed in another tab / on another device (e.g. the notification sound)
  useWsEvent('user.settings.changed', ({ userId, settings }) => {
    if (userId === me.user.id) qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, settings } : prev));
  });
  useWsEvent('user.profile.changed', ({ user }) => {
    if (user.id === me.user.id) qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, user } : prev));
    void qc.invalidateQueries({ queryKey: coreKeys.members(org.id) });
    void qc.invalidateQueries({ queryKey: coreKeys.member(org.id, user.id) });
  });

  const updateSettings = useCallback(
    async (patch: Record<string, unknown>) => {
      await settingsMutation.mutateAsync(patch);
    },
    [settingsMutation],
  );

  const value = useMemo<SessionValue>(
    () => ({
      me,
      user: me.user,
      settings: me.settings,
      org,
      orgs: me.orgs,
      projects,
      projectsReady: projectsQuery.isSuccess,
      project,
      setOrg: (orgId) => void switchOrg(org.id, orgId, { qc, setApiOrg, updateSettings, goHome: () => navigate({ to: '/' }) }),
      setProject: (projectId) => void updateSettings({ currentProjectId: projectId }),
      updateSettings,
      hasRole: (role) => roleAtLeast(org.role, role),
    }),
    [me, org, projects, projectsQuery.isSuccess, project, updateSettings, qc, navigate],
  );

  // PLQ-632: keyed by the org, so a switch (here, or from another device through
  // user.settings.changed) remounts the shell: no component keeps the old org's state or topics
  return (
    <SessionContext.Provider value={value}>
      <Fragment key={org.id}>{children}</Fragment>
    </SessionContext.Provider>
  );
}
