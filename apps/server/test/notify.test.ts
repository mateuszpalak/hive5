import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HiveEventMap } from '@hive/contracts';
import { notifyUsers, sm } from '../src/sdk.ts';
import { createTestApp, type TestApp } from './helpers.ts';

type Notification = HiveEventMap['notification']['notification'];

let t: TestApp;
let en: string;
let pl: string;
const heard: { to: unknown; n: Notification }[] = [];
const ctx = () => ({ bus: t.bus, identity: t.identity });

beforeAll(async () => {
  t = await createTestApp({ modules: [] });
  en = (await t.login('ala@example.com', 'Ala')).user.id;
  pl = (await t.login('jan@example.com', 'Jan')).user.id;
  await t.identity.updateSettings(en, { locale: 'en' });
  await t.identity.updateSettings(pl, { locale: 'pl' });
  t.bus.on('notification', (p, meta) => void heard.push({ to: meta.audience, n: p.notification }));
});
beforeEach(() => void heard.splice(0));
afterAll(() => t.close());

describe('notifyUsers (PLQ-827)', () => {
  it('sends one event per person, in their language and to nobody else', async () => {
    await notifyUsers(ctx(), [en, pl, en], { kind: 'task', title: sm('notify.unknownError'), body: (locale) => `${locale}: details`, link: '/tasks/1' });
    await t.bus.idle();
    expect(heard).toEqual([
      { to: { users: [en] }, n: { id: expect.any(String), kind: 'task', title: 'Unknown error', body: 'en: details', link: '/tasks/1', createdAt: expect.any(String) } },
      { to: { users: [pl] }, n: { id: expect.any(String), kind: 'task', title: 'Nieznany błąd', body: 'pl: details', link: '/tasks/1', createdAt: expect.any(String) } },
    ]);
    expect(heard[0]!.n.id).not.toBe(heard[1]!.n.id);
  });

  it('keeps a given id and time, plain text, and asks for the hints of each person', async () => {
    await notifyUsers(ctx(), [en, pl], {
      id: 'run-1',
      createdAt: '2026-01-02T03:04:05.000Z',
      kind: 'reminder',
      title: 'My note',
      body: '',
      hintsFor: (userId) => ({ activeElsewhere: true, activeClientIds: [`client-${userId}`] }),
    });
    await t.bus.idle();
    const base = { id: 'run-1', createdAt: '2026-01-02T03:04:05.000Z', kind: 'reminder', title: 'My note', body: '', activeElsewhere: true };
    expect(heard.map((h) => h.n)).toStrictEqual([
      { ...base, activeClientIds: [`client-${en}`] },
      { ...base, activeClientIds: [`client-${pl}`] },
    ]);
  });

  it('narrows the audience to the current members of a given organization', async () => {
    await notifyUsers(ctx(), [en], { kind: 'reminder', title: 'My note', body: '', onlyMembersOf: 'org-1' });
    await t.bus.idle();
    expect(heard.map((h) => h.to)).toEqual([{ users: [en], org: 'org-1' }]);
  });

  it('falls back to English when the settings of a person cannot be read, and still tells the others', async () => {
    const read = t.identity.getSettings.bind(t.identity);
    const spy = vi.spyOn(t.identity, 'getSettings').mockImplementation((userId) => (userId === en ? Promise.reject(new Error('settings unavailable')) : read(userId)));
    try {
      await notifyUsers(ctx(), [en, pl], { kind: 'system', title: sm('notify.unknownError'), body: '' });
    } finally {
      spy.mockRestore();
    }
    await t.bus.idle();
    expect(heard.map((h) => h.n.title)).toEqual(['Unknown error', 'Nieznany błąd']);
  });

  it('passes a failed emit on to the caller and stops there', async () => {
    const emit = vi.fn().mockRejectedValue(new Error('transport down'));
    await expect(notifyUsers({ bus: { emit }, identity: t.identity }, [en, pl], { kind: 'system', title: 'x', body: '' })).rejects.toThrow('transport down');
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
