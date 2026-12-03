import { File, FileImage, FileText, FileVideo, Files } from 'lucide-react';
import type { ReactNode } from 'react';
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

/** The file types: tabs of the Files screen (D59), `?kind=` (default: all). */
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
