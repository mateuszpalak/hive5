import { describe, expect, it } from 'vitest';
import {
  agentDecisionsOf,
  customSnoozeTime,
  decisionOf,
  inboxLinkParams,
  INBOX_TABS,
  KIND_LABEL,
  dueLabel,
  formatCost,
  formatTokens,
  inboxKeyAction,
  moveSelection,
  relativeTime,
  snoozeTime,
  tabLabel,
  turnsLabel,
} from './inbox-logic';
import { WIDGETS } from './logic';
import { agentDecisionsTarget } from './CountersWidget';

const key = (k: string, extra: Partial<KeyboardEvent> = {}, target: unknown = document.body) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 0,
  target: target as EventTarget,
  ...extra,
});

describe('inbox logic', () => {
  it('moves the selection with j/k and stays at the ends', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveSelection(ids, null, 1)).toBe('a');
    expect(moveSelection(ids, 'a', 1)).toBe('b');
    expect(moveSelection(ids, 'c', 1)).toBe('c');
    expect(moveSelection(ids, 'a', -1)).toBe('a');
    expect(moveSelection(ids, 'gone', -1)).toBe('a');
    expect(moveSelection([], 'a', 1)).toBeNull();
  });

  it('maps keys to actions, but not while typing or with modifiers', () => {
    expect(inboxKeyAction(key('j'))).toBe('next');
    expect(inboxKeyAction(key('k'))).toBe('prev');
    expect(inboxKeyAction(key('e'))).toBe('done');
    expect(inboxKeyAction(key('r'))).toBe('reply');
    expect(inboxKeyAction(key('u'))).toBe('toggleRead');
    expect(inboxKeyAction(key('x'))).toBeNull();
    expect(inboxKeyAction(key('j', { metaKey: true }))).toBeNull();
    expect(inboxKeyAction(key('j', {}, document.createElement('textarea')))).toBeNull();
    expect(inboxKeyAction(key('j', {}, document.createElement('input')))).toBeNull();
    // PLQ-496: ARIA text boxes and IME composition count as typing too
    const box = document.createElement('div');
    box.setAttribute('role', 'textbox');
    expect(inboxKeyAction(key('j', {}, box))).toBeNull();
    expect(inboxKeyAction(key('j', { isComposing: true }))).toBeNull();
    expect(inboxKeyAction(key('j', { keyCode: 229 }))).toBeNull();
  });

  it('reads the decision behind an item', () => {
    expect(decisionOf({ reply: { kind: 'decision', ref: { decisionKind: 'tool_approval', approvalId: 'a1' } } })).toEqual({
      kind: 'tool_approval',
      ref: { decisionKind: 'tool_approval', approvalId: 'a1' },
    });
    expect(decisionOf({ reply: { kind: 'decision', ref: {} } })).toBeNull();
    expect(decisionOf({ reply: { kind: 'none' } })).toBeNull();
  });

  it('snooze times are in the future', () => {
    const now = new Date('2026-11-26T10:00:00');
    expect(new Date(snoozeTime('20m', now)).getTime() - now.getTime()).toBe(20 * 60_000);
    expect(new Date(snoozeTime('tomorrow', now)).getHours()).toBe(9);
    expect(customSnoozeTime('2026-11-27T08:30', now)).toBe(new Date('2026-11-27T08:30').toISOString());
    expect(customSnoozeTime('2026-11-25T08:30', now)).toBeNull();
    expect(customSnoozeTime('', now)).toBeNull();
  });

  it('formats cost, tokens and times in Polish', () => {
    expect(formatCost(1.5)).toMatch(/^1,50\s?(USD|\$)$/);
    expect(formatCost(0.0123, true)).toMatch(/^≥ 0,012/);
    expect(formatTokens(12_300)).toMatch(/12,3/);
    const now = new Date('2026-11-26T10:00:00').getTime();
    expect(relativeTime(new Date(now - 20_000).toISOString(), now)).toBe('przed chwilą');
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 min temu');
    expect(dueLabel(new Date('2026-11-27T09:00:00').toISOString(), new Date(now))).toBe('jutro 09:00');
    expect(tabLabel('needs_action')).toBe('Wymaga decyzji');
  });

  it('adds the v3 widgets to the dashboard list', () => {
    expect(WIDGETS.map((w) => w.label)).toEqual(expect.arrayContaining(['Przypomnienia', 'Koszt agentów']));
  });
});

describe('turnsLabel', () => {
  it('uses Polish plural forms', () => {
    expect([1, 2, 4, 5, 12, 22, 25, 0].map(turnsLabel)).toEqual(['1 tura', '2 tury', '4 tury', '5 tur', '12 tur', '22 tury', '25 tur', '0 tur']);
  });
});

describe('PLQ-561: agent decisions in Inbox', () => {
  it('has its own tab right after "Agent activity", and a kind label', () => {
    expect(INBOX_TABS.indexOf('agent_decisions')).toBe(INBOX_TABS.indexOf('agent_activity') + 1);
    expect(tabLabel('agent_decisions')).toMatch(/^(Agent decisions|Decyzje agentów)$/);
    expect(KIND_LABEL.agent_decision).toMatch(/^(Agent decided|Agent zdecydował)$/);
  });

  it('an agent_decision item goes to the agents module slot with its flow', () => {
    expect(agentDecisionsOf({ kind: 'agent_decision', ref: { flowId: 'f1' } })).toEqual({ kind: 'agent_decision', ref: { flowId: 'f1' } });
    expect(agentDecisionsOf({ kind: 'agent_decision' })).toBeNull();
    expect(agentDecisionsOf({ kind: 'agent_activity', ref: { flowId: 'f1' } })).toBeNull();
  });

  it('a link opens a known filter and an item', () => {
    expect(inboxLinkParams('?tab=inbox&filter=agent_decisions&item=flow%3Af1')).toEqual({ filter: 'agent_decisions', item: 'flow:f1' });
    expect(inboxLinkParams('?filter=nope')).toEqual({ filter: null, item: null });
  });

  it('the dashboard counter leads to the Inbox filter, else to the newest run', () => {
    expect(agentDecisionsTarget({ latestRunId: 'r1' }, true)).toBe('/dashboard?tab=inbox&filter=agent_decisions');
    expect(agentDecisionsTarget({ latestRunId: 'r1' }, false)).toBe('/agents/runs/r1');
    expect(agentDecisionsTarget({ latestRunId: null }, false)).toBeNull();
    expect(agentDecisionsTarget(null, true)).toBeNull();
  });
});
