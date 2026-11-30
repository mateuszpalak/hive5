import { useRouterState } from '@tanstack/react-router';
import { File, FileImage, FileText, FileVideo, Files } from 'lucide-react';
import type { ReactNode } from 'react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import { filesMessages } from './messages';
import type { FileKindFilter } from './types';

export type FilesTab = 'all' | FileKindFilter;

const tab = (id: FilesTab, icon: ReactNode) => ({
  id,
  icon,
  get label() {
    return filesMessages.t(`tab.${id}`);
  },
});

export const FILE_TABS: { id: FilesTab; readonly label: string; icon: ReactNode }[] = [
  tab('all', <Files />),
  tab('image', <FileImage />),
  tab('document', <FileText />),
  tab('media', <FileVideo />),
  tab('other', <File />),
];

/** The list's type filter: `?kind=image|document|media|other` (default: all). */
export function validateFilesSearch(search: Record<string, unknown>): { kind?: FileKindFilter } {
  const kind = FILE_TABS.find((t) => t.id !== 'all' && t.id === search['kind'])?.id;
  return kind && kind !== 'all' ? { kind } : {};
}

/** The Files section sidebar (PLQ-445): file types, which used to be pills on the page. */
export function FileKindsSection() {
  const { t } = filesMessages.useT();
  const kind = useRouterState({ select: (s) => (s.location.pathname === '/files' ? ((s.location.search as { kind?: FilesTab }).kind ?? 'all') : null) });
  return (
    <SidebarNavGroup label={t('sidebar.types')}>
      {FILE_TABS.map((tab) => (
        <SidebarLink key={tab.id} to="/files" {...(tab.id === 'all' ? {} : { search: { kind: tab.id } })} active={kind === tab.id} icon={tab.icon} label={tab.label} />
      ))}
    </SidebarNavGroup>
  );
}
