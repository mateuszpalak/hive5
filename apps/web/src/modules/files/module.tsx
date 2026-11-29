import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Paperclip } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { FileKindsSection, validateFilesSearch } from './Sidebar';

/** Pliki — browser of chat attachments the user can read. */
export default defineWebModule({
  id: 'files',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/files', component: lazyRouteComponent(() => import('./FilesPage'), 'FilesPage'), validateSearch: validateFilesSearch })],
  navItems: [{ to: '/files', label: 'Pliki', icon: Paperclip, order: 55 }],
  sidebarSections: [{ id: 'files.kinds', nav: '/files', order: 10, component: FileKindsSection }],
});
