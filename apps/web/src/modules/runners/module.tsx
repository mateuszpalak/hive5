import { Laptop } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';

/** Runners (PLAN §4a): Ustawienia → Urządzenia. */
export default defineWebModule({
  id: 'runners',
  settingsPanels: [{ id: 'devices', label: 'Urządzenia', icon: Laptop, order: 15, component: DevicesPanel }],
});
