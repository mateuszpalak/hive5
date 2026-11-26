// STUB — owned by the knowledge module agent; replace freely. See docs/ARCHITECTURE.md (web modules).
import { createRoute } from '@tanstack/react-router';
import { BookOpen } from 'lucide-react';
import { ComingSoon, defineWebModule } from '@/shell';

export default defineWebModule({
  id: 'knowledge',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/knowledge', component: () => <ComingSoon title="Wiedza" description="Wspólna wiedza organizacji: notatki, PRD, ADR, zasady i pamięć." icon={<BookOpen />} /> }),
  ],
  navItems: [{ to: '/knowledge', label: 'Wiedza', icon: BookOpen, order: 50 }],
});
