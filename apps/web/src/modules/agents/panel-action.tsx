import { SidebarAddButton } from '@/shell';
import { openNewAgent } from './team-templates';
import { agentsMessages } from './messages';

export function NewAgentAction() {
  return <SidebarAddButton label={agentsMessages.t('newAgent')} onClick={() => openNewAgent()} />;
}
