import { describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/ui';
import { headerMenuItems } from './header-menu';
import { messageMenuItems, type MessageMenuActions } from './components/message-menu';
import { chatComponentMessages } from './components/messages';
import { chatViewMessages } from './view.messages';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));

const labels = (items: MenuItem[]): string[] => items.flatMap((it) => (it.type === 'separator' || it.type === 'label' ? [] : [String(it.label)]));
const duplicates = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
const noop = () => {};
const bools = [false, true];

function allMessageActions(): MessageMenuActions[] {
  const optional = ['copyText', 'replyInThread', 'remind', 'stopReply', 'edit', 'delete'] as const;
  return Array.from({ length: 1 << optional.length }, (_, mask) => {
    const a: MessageMenuActions = { createTask: noop, saveKnowledge: noop, copyLink: noop };
    optional.forEach((k, i) => mask & (1 << i) && (a[k] = noop));
    return a;
  });
}

describe('chat "…" menus list each action once', () => {
  const { t } = chatViewMessages;
  const { t: tr } = chatComponentMessages;

  it('header menu: no duplicates; Search always in "…"; Members and notifications when given', () => {
    const notifications: MenuItem[] = [
      { type: 'label', label: 'n' },
      { label: 'Level', onSelect: noop },
    ];
    for (const channel of bools)
      for (const members of bools)
        for (const notify of bools)
          for (const handoff of bools)
            for (const leave of bools) {
              const o = { channel, members, notify, handoff, leave };
              const items = labels(
                headerMenuItems({
                  search: noop,
                  ...(members ? { members: { count: 3, open: noop } } : {}),
                  ...(notify ? { notifications } : {}),
                  ...(channel ? { openDetails: noop } : {}),
                  ...(handoff ? { handoff: noop } : {}),
                  ...(leave ? { leave: noop } : {}),
                }),
              );
              expect(duplicates(items), JSON.stringify(o)).toEqual([]);
              expect(items.includes(t('search')), JSON.stringify(o)).toBe(true);
              expect(items.includes(t('membersCount', { count: 3 })), JSON.stringify(o)).toBe(members);
              expect(items.includes('Level'), JSON.stringify(o)).toBe(notify);
              expect(items.includes(t('channelDetails')), JSON.stringify(o)).toBe(channel);
              expect(items.includes(t('handoff'))).toBe(handoff);
              expect(items.includes(t('leaveDm'))).toBe(leave);
            }
  });

  it('message menu and sheet: no duplicates; Reply in thread only in the sheet (the toolbar has its own button)', () => {
    for (const a of allMessageActions()) {
      const menu = labels(messageMenuItems(a, 'menu'));
      const sheet = labels(messageMenuItems(a, 'sheet'));
      expect(duplicates(menu)).toEqual([]);
      expect(duplicates(sheet)).toEqual([]);
      expect(menu).not.toContain(tr('message.replyInThread'));
      expect(menu).not.toContain(tr('message.copyText'));
      expect(sheet.includes(tr('message.replyInThread'))).toBe(Boolean(a.replyInThread));
      expect(sheet.includes(tr('message.copyText'))).toBe(Boolean(a.copyText));
      expect(sheet.slice(sheet.length - menu.length)).toEqual(menu);
    }
  });

  it('no stray separator', () => {
    const items = messageMenuItems({ createTask: noop, saveKnowledge: noop, copyLink: noop }, 'menu');
    expect(items.some((it) => it.type === 'separator')).toBe(false);
  });
});
