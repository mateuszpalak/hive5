import { describe, expect, it } from 'vitest';
import { isNoChangesResult } from './engine.ts';
import { matchesEventName, matchesFilter, normalizeText, validateFilter } from './filter.ts';
import { filterMatcher } from './safe-regex.ts';
import { compileSchedule, nextRuns, Scheduler, scheduleFromPreset, slotOf, validateSchedule } from './schedule.ts';
import { getPath, renderDeep, renderTemplate } from './template.ts';

describe('template', () => {
  const vars = { issue: { title: 'Boom', count: 3, tags: ['a', 'b'] }, actions: [{ task: { id: 't1' } }], empty: '' };
  it('reads dot paths incl. array indexes', () => {
    expect(getPath(vars, 'issue.title')).toBe('Boom');
    expect(getPath(vars, 'actions.0.task.id')).toBe('t1');
    expect(getPath(vars, 'issue.missing.deep')).toBeUndefined();
    expect(getPath(vars, 'issue.title.length')).toBeUndefined();
  });
  it('an unclosed tag costs linear time', () => {
    const started = performance.now();
    for (const text of [`{{a|${' '.repeat(100_000)}`, `${'{{a|'.repeat(25_000)}}x}}`]) expect(renderTemplate(text, vars)).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it('renders values, JSON and defaults', () => {
    expect(renderTemplate('Error: {{ issue.title }} ({{issue.count}}x)', vars)).toBe('Error: Boom (3x)');
    expect(renderTemplate('{{issue.tags}}', vars)).toBe('["a","b"]');
    expect(renderTemplate('{{nope}}|{{ empty | brak }}|{{nope|domyślnie}}', vars)).toBe('|brak|domyślnie');
    expect(renderDeep({ a: ['{{issue.title}}', 1], b: { c: '{{issue.count}}' } }, vars)).toEqual({ a: ['Boom', 1], b: { c: '3' } });
  });
});

describe('filter', () => {
  const payload = { issue: { level: 'Error', count: 12, title: 'Zażółć gęślą' }, message: { body: 'Proszę o DEPLOY na prod', author: { kind: 'user' } }, pr: { draft: false, labels: ['bug', 'ui'] } };
  it('matches literals, lists and operators', async () => {
    const match = filterMatcher('org');
    expect(await matchesFilter(undefined, payload, match)).toBe(true);
    expect(await matchesFilter({}, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.level': 'error' }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.level': ['fatal', 'error'] }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.level': 'warning' }, payload, match)).toBe(false);
    expect(await matchesFilter({ 'message.body': { $contains: 'deploy' } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.title': { $contains: 'zazolc' } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.count': { $gte: 10, $lt: 20 } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.count': { $gt: '12' } }, payload, match)).toBe(false);
    expect(await matchesFilter({ 'pr.draft': { $ne: true } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'pr.draft': 'false' }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'pr.labels': 'bug' }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'pr.missing': { $exists: false } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'issue.level': { $exists: true } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'message.body': { $regex: '^proszę' } }, payload, match)).toBe(true);
    expect(await matchesFilter({ 'message.body': { $regex: '([' } }, payload, match)).toBe(false);
    expect(await matchesFilter({ $or: [{ 'issue.level': 'fatal' }, { 'issue.count': 12 }] }, payload, match)).toBe(true);
    expect(await matchesFilter({ $or: [{ 'issue.level': 'fatal' }] }, payload, match)).toBe(false);
    expect(await matchesFilter({ 'issue.level': { $in: ['error'] }, 'issue.count': { $nin: [1, 2] } }, payload, match)).toBe(true);
  });
  it('validates syntax', () => {
    expect(validateFilter({ a: { $foo: 1 } })).toHaveLength(1);
    expect(validateFilter({ a: { $regex: '(' } })).toHaveLength(1);
    expect(validateFilter({ $and: [] })).toHaveLength(1);
    expect(validateFilter({ a: 1, b: { $in: [1] } })).toEqual([]);
  });
  it('matches event names with wildcards', () => {
    expect(matchesEventName('pull_request.*', 'pull_request.opened')).toBe(true);
    expect(matchesEventName('*', 'x')).toBe(true);
    expect(matchesEventName('issue.created', 'issue.created')).toBe(true);
    expect(matchesEventName('issue.created', 'issue.resolved')).toBe(false);
    expect(matchesEventName('issue.*', 'issues.created')).toBe(false);
  });
  it('normalizes Polish text', () => {
    expect(normalizeText('ŁÓDŹ żółć')).toBe('lodz zolc');
  });
});

describe('schedule', () => {
  it('builds cron from presets', () => {
    expect(scheduleFromPreset({ type: 'daily', time: '09:00' })).toMatchObject({ cron: '0 9 * * *', timezone: 'Europe/Warsaw' });
    expect(scheduleFromPreset({ type: 'weekdays', time: '17:30' }).cron).toBe('30 17 * * 1-5');
    expect(scheduleFromPreset({ type: 'interval', minutes: 15 }).cron).toBe('* * * * *');
    expect(scheduleFromPreset({ type: 'cron' }, { cron: ' 0 */2 * * * ', timezone: 'UTC' })).toMatchObject({ cron: '0 */2 * * *', timezone: 'UTC' });
    expect(() => scheduleFromPreset({ type: 'daily', time: '25:00' })).toThrow();
    expect(() => scheduleFromPreset({ type: 'interval', minutes: 0 })).toThrow();
  });
  it('validates cron and timezone', () => {
    expect(validateSchedule({ kind: 'schedule', cron: '0 9 * * 1-5' })).toBeNull();
    expect(validateSchedule({ kind: 'schedule', cron: 'nonsense' })).toMatch(/cron/);
    expect(validateSchedule({ kind: 'schedule', cron: '' })).toMatch(/cron/);
    expect(validateSchedule({ kind: 'schedule', cron: '0 9 * * *', timezone: 'Mars/Olympus' })).toMatch(/time zone/);
  });
  it('computes next runs', () => {
    const from = new Date('2026-11-26T07:00:00Z');
    const daily = nextRuns(scheduleFromPreset({ type: 'daily', time: '09:00' }), 2, from);
    expect(daily.map((d) => d.toISOString())).toEqual(['2026-11-26T08:00:00.000Z', '2026-11-27T08:00:00.000Z']);
    const weekdays = nextRuns(scheduleFromPreset({ type: 'weekdays', time: '09:00' }), 3, new Date('2026-11-27T09:00:00Z'));
    expect(weekdays.map((d) => d.getUTCDay())).toEqual([1, 2, 3]);
    const interval = nextRuns(scheduleFromPreset({ type: 'interval', minutes: 30 }), 2, new Date('2026-11-26T07:00:30Z'));
    expect(interval[1]!.getTime() - interval[0]!.getTime()).toBe(30 * 60_000);
    expect(compileSchedule(scheduleFromPreset({ type: 'interval', minutes: 30 })).options.interval).toBe(1800);
    expect(slotOf(new Date('2026-11-26T07:00:42.5Z')).toISOString()).toBe('2026-11-26T07:00:00.000Z');
  });
  it('scheduler keeps one job per automation', () => {
    const s = new Scheduler(
      async () => {},
      () => {},
    );
    const trigger = scheduleFromPreset({ type: 'daily', time: '09:00' });
    s.sync('a', trigger, true);
    s.sync('a', trigger, true);
    s.sync('b', trigger, false);
    expect(s.size).toBe(1);
    expect(s.nextRun('a')).toBeInstanceOf(Date);
    s.sync('a', scheduleFromPreset({ type: 'daily', time: '10:00' }), true);
    expect(s.nextRun('a')!.getUTCMinutes()).toBe(0);
    s.remove('a');
    expect(s.has('a')).toBe(false);
    s.stop();
  });
});

describe('no-changes detection', () => {
  it('recognises markers and empty answers', () => {
    expect(isNoChangesResult('')).toBe(true);
    expect(isNoChangesResult(null)).toBe(true);
    expect(isNoChangesResult('[[brak-zmian]]')).toBe(true);
    expect(isNoChangesResult('  [[NO_UPDATE]]  ')).toBe(true);
    expect(isNoChangesResult('I checked everything. [[brak zmian]]')).toBe(true);
    expect(isNoChangesResult('Digest: 3 new PRs, 2 errors in Sentry. Details below…')).toBe(false);
    expect(isNoChangesResult(`${'Long report. '.repeat(20)} [[brak-zmian]]`)).toBe(false);
  });
});
