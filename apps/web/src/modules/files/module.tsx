import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Paperclip } from 'lucide-react';
import { defineWebModule } from '@/shell';

/** Pliki — browser of chat attachments the user can read. */
export default defineWebModule({
  id: 'files',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/files', component: lazyRouteComponent(() => import('./FilesPage'), 'FilesPage') })],
  navItems: [{ to: '/files', label: 'Pliki', icon: Paperclip, order: 55 }],
});
