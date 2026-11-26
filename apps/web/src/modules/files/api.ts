import type { Id } from '@hive/contracts';
import { api } from '@/shell';
import type { DirectoryLite, FileKindFilter, FilesPage } from './types';

export interface FilesFilter {
  q: string;
  kind: FileKindFilter | null;
}

export const filesKeys = {
  list: (orgId: Id, f: FilesFilter) => ['files', 'list', orgId, f.q, f.kind ?? 'all'] as const,
  directory: (orgId: Id) => ['files', 'directory', orgId] as const,
};

export const PAGE_SIZE = 40;

export const filesApi = {
  list: (f: FilesFilter, before?: string) =>
    api.get<FilesPage>('/api/chat/attachments', { query: { q: f.q || undefined, kind: f.kind ?? undefined, before, limit: PAGE_SIZE } }),
  link: (id: Id, opts: { download?: boolean }) => api.post<{ url: string; expiresAt: string }>(`/api/chat/attachments/${id}/link`, opts),
  directory: () => api.get<DirectoryLite>('/api/chat/directory'),
};
