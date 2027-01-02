import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Paperclip } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { filesMessages } from './messages';
import { filesViews, validateFilesSearch } from './tabs';

export default defineWebModule({
  id: 'files',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/files', component: lazyRouteComponent(() => import('./FilesPage'), 'FilesPage'), validateSearch: validateFilesSearch })],
  navItems: [
    {
      to: '/files',
      get label() {
        return filesMessages.t('nav');
      },
      icon: Paperclip,
      order: 55,
      menuPlacement: 'more',
      useViews: filesViews,
    },
  ],
});
