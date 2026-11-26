import { Waypoints } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { A2APanel } from './A2APanel';

/** A2A (Agent2Agent): Ustawienia → A2A — publish Hive5 agents, connect remote agents. */
export default defineWebModule({
  id: 'a2a',
  settingsPanels: [{ id: 'a2a', label: 'Agenci A2A', icon: Waypoints, order: 35, component: A2APanel }],
});
