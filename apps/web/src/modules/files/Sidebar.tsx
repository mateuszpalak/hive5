import { useRouterState } from '@tanstack/react-router';
import { File, FileImage, FileText, FileVideo, Files } from 'lucide-react';
import type { ReactNode } from 'react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import type { FileKindFilter } from './types';

export type FilesTab = 'all' | FileKindFilter;

export const FILE_TABS: { id: FilesTab; label: string; icon: ReactNode }[] = [
  { id: 'all', label: 'Wszystkie', icon: <Files /> },
  { id: 'image', label: 'Obrazy', icon: <FileImage /> },
  { id: 'document', label: 'Dokumenty', icon: <FileText /> },
  { id: 'media', label: 'Multimedia', icon: <FileVideo /> },
  { id: 'other', label: 'Inne', icon: <File /> },
];

/** The list's type filter: `?kind=image|document|media|other` (default: all). */
export function validateFilesSearch(search: Record<string, unknown>): { kind?: FileKindFilter } {
  const kind = FILE_TABS.find((t) => t.id !== 'all' && t.id === search['kind'])?.id;
  return kind && kind !== 'all' ? { kind } : {};
}

/** The Files section sidebar (PLQ-445): file types, which used to be pills on the page. */
export function FileKindsSection() {
  const kind = useRouterState({ select: (s) => (s.location.pathname === '/files' ? ((s.location.search as { kind?: FilesTab }).kind ?? 'all') : null) });
  return (
    <SidebarNavGroup label="Typy">
      {FILE_TABS.map((t) => (
        <SidebarLink key={t.id} to="/files" {...(t.id === 'all' ? {} : { search: { kind: t.id } })} active={kind === t.id} icon={t.icon} label={t.label} />
      ))}
    </SidebarNavGroup>
  );
}
