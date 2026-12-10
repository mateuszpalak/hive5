import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { defineWebModule } from '@/shell';
import { DeviceSessionsSlot } from './DeviceSessionsSlot';
import { DeviceTools } from './DeviceTools';
import { LocalNoticeWatcher } from './HerdrNotices';
import { OrcaHandoffPanel } from './OrcaHandoffPanel';

export default defineWebModule({
  id: 'workspace-tools',
  slots: {
    'task.panel': [{ id: 'workspace-tools.orca-handoff', order: 30, component: OrcaHandoffPanel }],
    'agents.device.sessions': [{ id: 'workspace-tools.device-sessions', order: 10, component: DeviceSessionsSlot }],
    'devices.device.tools': [{ id: 'workspace-tools.device-tools', order: 10, component: DeviceTools }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/herdr/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./HerdrLivePage'), 'HerdrLivePage') }),
    createRoute({ getParentRoute: () => parent, path: '/orca/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./OrcaPreviewPage'), 'OrcaPreviewPage') }),
    createRoute({ getParentRoute: () => parent, path: '/rex/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./RexSessionPage'), 'RexSessionPage') }),
  ],
  sectionRoutes: [
    { path: '/herdr', nav: '/agents' },
    { path: '/orca', nav: '/agents' },
    { path: '/rex', nav: '/agents' },
  ],
  Background: LocalNoticeWatcher,
});
