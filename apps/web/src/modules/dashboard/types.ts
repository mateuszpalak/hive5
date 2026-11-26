import type { Id, IsoDate, Reminder, UsageTotals } from '@hive/contracts';

/**
 * Response shapes of the dashboard module's v3 routes (apps/server/src/modules/dashboard/
 * inbox-routes.ts and usage.ts). Kept here because the web cannot import server code.
 */

export interface ConversationMessage {
  id: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null; name: string };
  body: string;
  createdAt: IsoDate;
  replyCount: number;
}

/** GET /api/dashboard/inbox/conversation */
export interface ConversationResponse {
  channel: { id: Id; name: string; kind: string; projectId: Id | null };
  threadId: Id | null;
  canWrite: boolean;
  messages: ConversationMessage[];
  draft: string;
}

/** GET /api/dashboard/reminders */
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

/** GET /api/dashboard/usage */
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
