import { describe, expect, it } from 'vitest';
import type { DashboardActivityItem, DashboardDecision } from '@hive/contracts';
import { buildRecap, recapCount, recapSince } from './recap';

const act = (p: Partial<DashboardActivityItem> & Pick<DashboardActivityItem, 'key' | 'title' | 'at'>): DashboardActivityItem => ({
  kind: 'agent_finished',
  link: `/x/${p.key}`,
  status: 'succeeded',
  ...p,
});
const dec = (p: Partial<DashboardDecision> & Pick<DashboardDecision, 'key' | 'kind' | 'createdAt'>): DashboardDecision => ({ title: p.key, link: `/d/${p.key}`, ref: {}, ...p });

const SINCE = '2026-11-27T10:00:00.000Z';
const at = (min: number) => new Date(Date.parse(SINCE) + min * 60_000).toISOString();

describe('recapSince', () => {
  const now = new Date('2026-11-28T10:00:00.000Z');
  it('counts from the last mark, else the last 24 h, never older than 7 days', () => {
    expect(recapSince('2026-11-28T08:00:00.000Z', now)).toEqual({ since: '2026-11-28T08:00:00.000Z', marked: true });
    expect(recapSince(undefined, now)).toEqual({ since: '2026-11-27T10:00:00.000Z', marked: false });
    expect(recapSince('2026-10-01T00:00:00.000Z', now)).toEqual({ since: '2026-11-21T10:00:00.000Z', marked: true });
    expect(recapSince('garbage', now).marked).toBe(false);
  });
});

describe('buildRecap', () => {
  it('groups what changed after the mark and leaves out older and cancelled events', () => {
    const groups = buildRecap(
      {
        activity: [
          act({ key: 'agent_run:1', title: 'Pszczoła: zakończył pracę', at: at(30) }),
          act({ key: 'agent_run:0', title: 'Pszczoła: zakończył pracę', at: at(-5) }),
          act({ key: 'agent_run:2', title: 'Recenzent: błąd', status: 'failed', at: at(40) }),
          act({ key: 'agent_run:3', title: 'Recenzent: przerwano', status: 'cancelled', at: at(41) }),
          act({ key: 'task_done:1', kind: 'task_done', title: 'Zadanie #4 gotowe', at: at(10) }),
          act({ key: 'handoff:1', kind: 'handoff', title: 'Ala przejęła zadanie', status: 'info', at: at(12) }),
          act({ key: 'doc:1', kind: 'knowledge', title: 'Nowy ADR', status: 'info', at: at(13) }),
        ],
        decisions: [
          dec({ key: 'gate:1', kind: 'workflow_gate', title: 'Bramka: wdrożenie', createdAt: at(20) }),
          dec({ key: 'gate:0', kind: 'workflow_gate', createdAt: at(-60) }),
          dec({ key: 'handoff:9', kind: 'handoff', title: 'Prośba od Ali', createdAt: at(21) }),
        ],
      },
      SINCE,
    );
    expect(groups.map((g) => [g.id, g.items.map((i) => i.key)])).toEqual([
      ['failed', ['agent_run:2']],
      ['waiting', ['gate:1']],
      ['handoffs', ['handoff:9', 'handoff:1']],
      ['done', ['agent_run:1', 'task_done:1']],
      ['knowledge', ['doc:1']],
    ]);
  });

  it('collapses runs of one agent and messages of one conversation, newest first', () => {
    const groups = buildRecap(
      {
        activity: [
          act({ key: 'agent_run:1', title: 'Pszczoła: zakończył pracę', at: at(5) }),
          act({ key: 'agent_run:2', title: 'Pszczoła: zakończył pracę', at: at(50) }),
          act({ key: 'agent_run:2', title: 'Pszczoła: zakończył pracę', at: at(50) }),
        ],
        decisions: [
          dec({ key: 'mention:1', kind: 'mention', title: 'Ala wspomina Cię w #dev', ref: { channelId: 'c1' }, createdAt: at(1) }),
          dec({ key: 'mention:2', kind: 'mention', title: 'Ola wspomina Cię w #dev', ref: { channelId: 'c1' }, createdAt: at(9) }),
          dec({ key: 'dm:3', kind: 'dm', title: 'Wiadomość od Eli', ref: { channelId: 'c2' }, createdAt: at(3) }),
        ],
      },
      SINCE,
    );
    const done = groups.find((g) => g.id === 'done')!;
    expect(done.items).toEqual([expect.objectContaining({ key: 'agent_run:2', count: 2 })]);
    const messages = groups.find((g) => g.id === 'messages')!;
    expect(messages.items.map((i) => [i.title, i.count])).toEqual([
      ['Ola wspomina Cię w #dev', 2],
      ['Wiadomość od Eli', 1],
    ]);
    expect(messages.items[0]!.detail).toBe('2 nowe wiadomości w tej rozmowie');
    expect(recapCount(groups)).toBe(5);
  });

  it('drops a workflow failure that a later run of the same workflow fixed', () => {
    const groups = buildRecap(
      {
        activity: [
          act({ key: 'workflow_run:a', kind: 'workflow_finished', title: 'Release: błąd', status: 'failed', at: at(5) }),
          act({ key: 'workflow_run:b', kind: 'workflow_finished', title: 'Release: zakończony', status: 'succeeded', at: at(25) }),
          act({ key: 'workflow_run:c', kind: 'workflow_finished', title: 'Nightly: błąd', status: 'failed', at: at(26) }),
        ],
        decisions: [],
      },
      SINCE,
    );
    expect(groups.find((g) => g.id === 'failed')!.items.map((i) => i.key)).toEqual(['workflow_run:c']);
  });

  it('collapses identical news reported twice', () => {
    const groups = buildRecap(
      {
        activity: [
          act({ key: 'artifact:1', kind: 'artifact', title: 'Nowy artefakt: Changelog', detail: 'Wydanie', status: 'info', at: at(5) }),
          act({ key: 'artifact:2', kind: 'artifact', title: 'Nowy artefakt: Changelog', detail: 'Wydanie', status: 'info', at: at(6) }),
          act({ key: 'artifact:3', kind: 'artifact', title: 'Nowy artefakt: Changelog', detail: 'Inne', status: 'info', at: at(7) }),
        ],
        decisions: [],
      },
      SINCE,
    );
    expect(groups[0]!.items.map((i) => [i.key, i.count])).toEqual([
      ['artifact:3', 1],
      ['artifact:2', 2],
    ]);
  });

  it('caps each group and keeps the total', () => {
    const activity = Array.from({ length: 8 }, (_, i) => act({ key: `task_done:${i}`, kind: 'task_done', title: `Zadanie #${i} gotowe`, at: at(i + 1) }));
    const [done] = buildRecap({ activity, decisions: [] }, SINCE, 5);
    expect(done!.items).toHaveLength(5);
    expect(done!.total).toBe(8);
    expect(done!.items[0]!.key).toBe('task_done:7');
  });
});
