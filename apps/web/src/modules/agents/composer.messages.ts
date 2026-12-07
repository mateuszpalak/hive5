import { defineMessages } from '@/shell';

/** D82: the agent controls in a conversation's composer bar and the channel's "Always plan first". */
export const composerMessages = defineMessages(
  'agents.composer',
  {
    plan: 'Plan',
    planShortcut: '⇧Tab',
    planOffTitle: 'Plan first: for this message the agent prepares a plan and waits for your approval before it changes anything (⇧Tab)',
    planOnTitle: 'This message: the agent prepares a plan first and waits for your approval (⇧Tab to turn off)',
    planChannelTitle: 'Agents in this channel always plan first (channel settings)',
    planAgentTitle: '{name} always plans first (agent settings)',
    autonomyDm: 'Autonomy level in this conversation',
    model: 'Model of {name}: {model}. Opens the agent.',
    channelPlan: 'Always plan first',
    channelPlanHelp: 'Agents mentioned in this channel prepare a plan and wait for approval before they change anything. Without it, "Plan" in the message field asks for one message.',
  },
  {
    plan: 'Plan',
    planShortcut: '⇧Tab',
    planOffTitle: 'Najpierw plan: przy tej wiadomości agent przygotuje plan i zaczeka na Twoją akceptację, zanim cokolwiek zmieni (⇧Tab)',
    planOnTitle: 'Ta wiadomość: agent najpierw przygotuje plan i zaczeka na Twoją akceptację (⇧Tab, aby wyłączyć)',
    planChannelTitle: 'Agenty na tym kanale zawsze najpierw planują (ustawienia kanału)',
    planAgentTitle: '{name} zawsze najpierw planuje (ustawienia agenta)',
    autonomyDm: 'Poziom autonomii w tej rozmowie',
    model: 'Model agenta {name}: {model}. Otwiera agenta.',
    channelPlan: 'Zawsze najpierw plan',
    channelPlanHelp: 'Agenty wołane na tym kanale przygotowują plan i czekają na akceptację, zanim cokolwiek zmienią. Bez tego „Plan” w polu wiadomości prosi o plan dla jednej wiadomości.',
  },
);
