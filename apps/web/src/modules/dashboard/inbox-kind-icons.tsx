import type { ReactNode } from 'react';
import { AlarmClock, Bot, FileText, ShieldAlert, Signpost, SquareCheckBig } from 'lucide-react';
import type { InboxItem } from '@hive/contracts';

export const KIND_ICON: Record<InboxItem['kind'], ReactNode> = {
  decision: <ShieldAlert />,
  task_assigned: <SquareCheckBig />,
  agent_activity: <Bot />,
  agent_decision: <Signpost />,
  reminder: <AlarmClock />,
  draft: <FileText />,
};
