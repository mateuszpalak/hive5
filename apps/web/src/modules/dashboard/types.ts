import type { Id, IsoDate, Reminder, UsageTotals } from '@hive/contracts';

export interface ConversationMessage {
  id: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null; name: string };
  body: string;
  createdAt: IsoDate;
  replyCount: number;
}

export interface ConversationResponse {
  channel: { id: Id; name: string; kind: string; projectId: Id | null };
  threadId: Id | null;
  canWrite: boolean;
  messages: ConversationMessage[];
  draft: string;
}

export interface RemindersWidgetResponse {
  due: Reminder[];
  upcoming: Reminder[];
  source: 'service' | 'mirror';
}

export interface AgentUsageRow {
  agentId: Id;
  name: string;
  totals: UsageTotals;
}

export interface DashboardUsageResponse {
  scope: 'mine' | 'org';
  source: 'service' | 'turns' | 'runs';
  today: { totals: UsageTotals; perAgent: AgentUsageRow[] };
  last7Days: {
    totals: UsageTotals;
    perAgent: AgentUsageRow[];
    perDay: { day: string; totals: UsageTotals }[];
  };
  from: IsoDate;
  generatedAt: IsoDate;
}
