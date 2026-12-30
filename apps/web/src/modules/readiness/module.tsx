import { defineWebModule } from '@/shell';
import { ProjectReadiness } from './ProjectReadiness';

export default defineWebModule({
  id: 'readiness',
  slots: { 'project.settings.repositories': [{ id: 'readiness.report', order: 45, component: ProjectReadiness }] },
});
