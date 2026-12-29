import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useDevicesValue } from './settings-values';
import { DevicesPanel } from './DevicesPanel';
import { ProjectEnvironments } from './ProjectEnvironments';
import { RunEnvironmentCard } from './RunEnvironmentCard';
import { HostRunnerSteps } from './HostRunner';
import { OnboardingDeviceStep } from './OnboardingDeviceStep';
import { OpenPreviewsIndicator } from './OpenPreviews';
import { TaskPreviews } from './RunPreview';
import { runnersMessages } from './messages';
import { runnersOnboardingFacts, runnersProvides } from './provides';

const { t } = runnersMessages;

export default defineWebModule({
  id: 'runners',
  provides: runnersProvides,
  onboardingFacts: runnersOnboardingFacts,
  slots: {
    'project.settings.repositories': [{ id: 'runners.environments', order: 50, component: ProjectEnvironments }],
    'shell.topbar.before-search': [{ id: 'runners.open-previews', order: 10, component: OpenPreviewsIndicator }],
    'task.top': [{ id: 'runners.previews', order: 20, component: TaskPreviews }],
    'agents.run.environment': [{ id: 'runners.run-environment', order: 10, component: RunEnvironmentCard }],
    'devices.hostRunner': [{ id: 'runners.host-runner', order: 10, component: HostRunnerSteps }],
    'onboarding.device': [{ id: 'runners.onboarding-device', order: 10, component: OnboardingDeviceStep }],
  },
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') })],
  sectionRoutes: [{ path: '/import', nav: '/chat' }],
  settingsSections: [
    {
      id: 'devices',
      get label() {
        return t('settings.devices');
      },
      get hint() {
        return t('settings.devicesHint');
      },
      order: 15,
      panel: 'devices',
      scope: 'personal',
      keywords: ['urządzenie', 'komputer', 'device', 'computer', 'runner', 'herdr', 'rex', 'orca', 'agenty naraz', 'agents at once'],
      component: DevicesPanel,
      useValue: useDevicesValue,
    },
  ],
  paletteCommands: [
    {
      id: 'runners.claude-import',
      get label() {
        return t('import.command');
      },
      get hint() {
        return t('import.commandHint');
      },
      keywords: ['claude code', 'cli', 'import', 'resume', 'session', 'conversation', 'sesja', 'rozmowa'],
      icon: SquareTerminal,
      to: '/import/claude-code',
    },
  ],
  menuItems: {
    'channel.create': [
      {
        id: 'runners.claude-import',
        get label() {
          return t('import.command');
        },
        icon: SquareTerminal,
        order: 50,
        to: '/import/claude-code',
      },
    ],
  },
});
