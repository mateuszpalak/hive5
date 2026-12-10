import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Actor, CanvasDocument, CanvasRevision, CanvasRevisionSummary, Id } from '@hive/contracts';
import { api, ApiError, useSession } from '@/shell';
import { canvasMessages } from './messages';

const B = '/api/canvas/channels';

export const canvasKeys = {
  all: (orgId: Id) => ['canvas', orgId] as const,
  doc: (orgId: Id, channelId: Id) => ['canvas', orgId, 'doc', channelId] as const,
  revisions: (orgId: Id, channelId: Id) => ['canvas', orgId, 'revisions', channelId] as const,
  revision: (orgId: Id, channelId: Id, revision: number) => ['canvas', orgId, 'revision', channelId, revision] as const,
};

export interface CanvasResponse {
  canvas: CanvasDocument;
  canWrite: boolean;
}

export interface PublishResult {
  canvas: CanvasDocument;
  doc: { id: Id; title: string; version: number; scope: 'org' | 'project' | 'user' | 'agent'; url: string; created: boolean };
}

export const canvasApi = {
  get: (channelId: Id) => api.get<CanvasResponse>(`${B}/${channelId}`),
  save: (channelId: Id, body: { body: string; title?: string; expectedRevision: number }) => api.put<{ canvas: CanvasDocument }>(`${B}/${channelId}`, body).then((r) => r.canvas),
  append: (channelId: Id, body: { text: string; section?: string | null }) => api.post<{ canvas: CanvasDocument }>(`${B}/${channelId}/append`, body).then((r) => r.canvas),
  revisions: (channelId: Id, opts: { before?: number; limit?: number } = {}) =>
    api.get<{ revisions: CanvasRevisionSummary[] }>(`${B}/${channelId}/revisions`, { query: opts }).then((r) => r.revisions),
  revision: (channelId: Id, revision: number) => api.get<{ revision: CanvasRevision }>(`${B}/${channelId}/revisions/${revision}`).then((r) => r.revision),
  restore: (channelId: Id, body: { revision: number; expectedRevision: number }) => api.post<{ canvas: CanvasDocument }>(`${B}/${channelId}/restore`, body).then((r) => r.canvas),
  publish: (channelId: Id, body: { scope?: 'org' | 'project'; title?: string }) => api.post<PublishResult>(`${B}/${channelId}/publish`, body),
};

export function useCanvas(channelId: Id, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: canvasKeys.doc(org.id, channelId),
    queryFn: () => canvasApi.get(channelId),
    enabled,
    retry: (n, err) => n < 2 && (err as { status?: number }).status !== 403 && (err as { status?: number }).status !== 404,
  });
}

export function useRevisions(channelId: Id, enabled = true) {
  const { org } = useSession();
  return useQuery({ queryKey: canvasKeys.revisions(org.id, channelId), queryFn: () => canvasApi.revisions(channelId, { limit: 200 }), enabled });
}

export function useRevision(channelId: Id, revision: number | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: canvasKeys.revision(org.id, channelId, revision ?? -1),
    queryFn: async (): Promise<CanvasRevision | null> => {
      if (revision === null) return null;
      if (revision === 0) return { canvasId: '', revision: 0, title: '', body: '', author: null, createdAt: '', restoredFrom: null };
      return canvasApi.revision(channelId, revision).catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'not_found') return null;
        throw err;
      });
    },
    enabled: revision !== null,
    staleTime: Infinity,
  });
}

export function useStoreCanvas(channelId: Id) {
  const qc = useQueryClient();
  const { org } = useSession();
  return (canvas: CanvasDocument) => storeCanvas(qc, org.id, channelId, canvas);
}

export function storeCanvas(qc: ReturnType<typeof useQueryClient>, orgId: Id, channelId: Id, canvas: CanvasDocument) {
  qc.setQueryData<CanvasResponse>(canvasKeys.doc(orgId, channelId), (prev) => {
    if (!prev) return prev;
    if (prev.canvas.revision > canvas.revision) return prev;
    return { ...prev, canvas };
  });
  void qc.invalidateQueries({ queryKey: canvasKeys.revisions(orgId, channelId) });
}

export function usePublish(channelId: Id) {
  const store = useStoreCanvas(channelId);
  return useMutation({
    mutationFn: (body: { scope?: 'org' | 'project'; title?: string }) => canvasApi.publish(channelId, body),
    onSuccess: (r) => store(r.canvas),
  });
}

interface DirectoryLite {
  users: { id: Id; name: string; avatarUrl: string | null }[];
  agents: { id: Id; slug?: string; name: string; avatar: string | null }[];
}

export interface ActorInfo {
  name: string;
  avatarName: string;
  kind: 'user' | 'agent' | 'system';
  src: string | null;
  slug: string | null;
}

export function useActor(): (actor: Actor | null | undefined) => ActorInfo {
  const { org, user } = useSession();
  const { data } = useQuery({ queryKey: ['chat', 'directory', org.id], queryFn: () => api.get<DirectoryLite>('/api/chat/directory'), staleTime: 60_000 });
  return useMemo(
    () => (actor) => {
      if (!actor) return { name: '–', avatarName: '–', kind: 'system', src: null, slug: null };
      if (actor.kind === 'system') return { name: canvasMessages.t('actor.system'), avatarName: canvasMessages.t('actor.system'), kind: 'system', src: null, slug: null };
      if (actor.kind === 'user') {
        const u = data?.users.find((x) => x.id === actor.id);
        const name = actor.id === user.id ? canvasMessages.t('actor.you') : (u?.name ?? canvasMessages.t('actor.someone'));
        return { name, avatarName: u?.name ?? (actor.id === user.id ? user.name : name), kind: 'user', src: u?.avatarUrl ?? (actor.id === user.id ? (user.avatarUrl ?? null) : null), slug: null };
      }
      const a = data?.agents.find((x) => x.id === actor.id);
      const name = a?.name ?? canvasMessages.t('actor.agent');
      return { name, avatarName: name, kind: 'agent', src: a?.avatar ?? null, slug: a?.slug ?? null };
    },
    [data, user.id, user.name, user.avatarUrl],
  );
}

export function useActorName(): (actor: Actor | null | undefined) => string {
  const actor = useActor();
  return useMemo(() => (a) => actor(a).name, [actor]);
}
