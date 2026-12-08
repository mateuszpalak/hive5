import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_ERROR_CODES, LOCALE_HEADER } from '@hive/contracts';
import { api, ApiError } from './api';
import { genericErrorMessage, errorCodeMessage, parseApiError } from './api-errors';
import { setLocalePreference } from './i18n';
import { serverMessageText, serverText, systemMessageBody } from './server.messages';

afterEach(() => vi.unstubAllGlobals());

describe('parseApiError', () => {
  it('keeps a known code with the server message and details', () => {
    expect(parseApiError(409, { error: { code: 'canvas_conflict', message: 'Zmieniony', details: { current: 2 } } })).toEqual({
      code: 'canvas_conflict',
      rawCode: 'canvas_conflict',
      message: 'Zmieniony',
      details: { current: 2 },
    });
  });

  it('turns a code from a newer server into unknown, keeping its raw value and message', () => {
    expect(parseApiError(409, { error: { code: 'brand_new_code', message: 'Nowy powód' } })).toMatchObject({ code: 'unknown', rawCode: 'brand_new_code', message: 'Nowy powód' });
    expect(parseApiError(409, { error: { code: 'brand_new_code', message: ' ' } }).message).toBe(genericErrorMessage());
  });

  // PLQ-485 (D42): the server sends English text with a message key; the client shows the active language
  it('translates a known message key with its params, in Polish and in English', () => {
    const body = { error: { code: 'conflict', message: 'Channel #ops already exists', key: 'channelAlreadyExists', params: { name: 'ops' } } };
    setLocalePreference('pl');
    expect(parseApiError(409, body).message).toBe('Kanał #ops już istnieje');
    setLocalePreference('en');
    expect(parseApiError(409, body).message).toBe('Channel #ops already exists');
    setLocalePreference('pl');
  });

  it('keeps the server text for a key this client does not know, or without a key', () => {
    setLocalePreference('pl');
    expect(parseApiError(404, { error: { code: 'not_found', message: 'Gone fishing', key: 'brandNewKey' } }).message).toBe('Gone fishing');
    expect(parseApiError(400, { error: { code: 'bad_request', message: 'upstream said no' } }).message).toBe('upstream said no');
  });

  it('falls back to the status for missing or malformed bodies', () => {
    expect(parseApiError(502, '<html>Bad gateway</html>')).toMatchObject({ code: 'service_unavailable', rawCode: null, message: errorCodeMessage('service_unavailable') });
    expect(parseApiError(404, undefined).code).toBe('not_found');
    expect(parseApiError(418, { error: 'nope' })).toMatchObject({ code: 'unknown', message: genericErrorMessage() });
  });
});

describe('errorCodeMessage', () => {
  it('has a Polish message for every server code and the client codes', () => {
    for (const code of [...API_ERROR_CODES, 'network', 'blocked', 'unknown'] as const) {
      const message = errorCodeMessage(code);
      expect(message.length, code).toBeGreaterThan(3);
      expect(message, code).not.toMatch(/undefined/);
    }
  });
});

describe('ApiError from responses', () => {
  it('maps a validation_failed body through api.*', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'validation_failed', message: 'Niepoprawne dane', details: [{ path: ['name'] }] } }), { status: 400 })),
    );
    const err = await api.post('/api/projects', { name: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'validation_failed', rawCode: 'validation_failed', details: [{ path: ['name'] }] });
  });

  it('sends the language shown now with every request (PLQ-490)', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    setLocalePreference('en');
    await api.get('/api/dashboard');
    expect((fetch.mock.calls[0]![1].headers as Record<string, string>)[LOCALE_HEADER]).toBe('en');
    setLocalePreference('pl');
    await api.get('/api/dashboard');
    expect((fetch.mock.calls[1]![1].headers as Record<string, string>)[LOCALE_HEADER]).toBe('pl');
  });

  it('gives an empty 503 a code and a Polish message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    await expect(api.get('/api/x')).rejects.toMatchObject({ code: 'service_unavailable', message: errorCodeMessage('service_unavailable') });
  });
});

describe('systemMessageBody (PLQ-485)', () => {
  const notice = { body: 'Ala archived the channel. It can still be read and searched.', metadata: { kind: 'channel_archived', i18n: { key: 'notice.channelArchived', params: { name: 'Ala' } } } };

  it('shows a system message in the reader language from metadata.i18n', () => {
    setLocalePreference('pl');
    expect(systemMessageBody(notice)).toBe('Kanał zarchiwizowany przez Ala. Nadal można go czytać i przeszukiwać.');
    setLocalePreference('en');
    expect(systemMessageBody(notice)).toBe(notice.body);
    setLocalePreference('pl');
  });

  it('keeps the stored body of an older message or an unknown key', () => {
    expect(systemMessageBody({ body: 'old notice', metadata: { kind: 'channel_archived' } })).toBe('old notice');
    expect(systemMessageBody({ body: 'newer', metadata: { i18n: { key: 'notice.fromTheFuture' } } })).toBe('newer');
  });

  it('shows the requester of a handoff that it was sent, the executor "Accept or reject"', () => {
    setLocalePreference('en');
    const params = { title: 'Report', url: '/team?handoff=1' };
    const m = { body: 'x', metadata: { team: 'handoff', i18n: { key: 'notice.handoffRequest', params }, i18nFor: { ala: { key: 'notice.handoffSent', params } } } };
    expect(systemMessageBody(m, 'ala')).toBe('**Handoff request sent** (Team limits): Report\nWaiting for an answer. [Open the request](/team?handoff=1)');
    expect(systemMessageBody(m, 'bartek')).toBe('**Handoff request** (Team limits): Report\n[Accept or reject](/team?handoff=1)');
    setLocalePreference('pl');
  });
});

describe('server text with a message key (PLQ-490)', () => {
  it('shows a catalog kind param with its label in the reader language', () => {
    setLocalePreference('pl');
    expect(serverMessageText('catalogItemNotInstalled', { itemKind: 'skill', slug: 'review' }, 'x')).toBe('Nie zainstalowano: skill „review”');
    setLocalePreference('en');
    expect(serverMessageText('catalogItemNotInstalled', { itemKind: 'skill', slug: 'review' }, 'x')).toBe('Not installed: skill "review"');
    // a value that is not a catalog kind stays as it is
    expect(serverMessageText('catalogItemNotInstalled', { itemKind: 'gadget', slug: 'x' }, 'x')).toBe('Not installed: gadget "x"');
    setLocalePreference('pl');
  });

  it('shows the object and outcome of an activity row in the reader language, else the English text', () => {
    expect(serverText({ key: 'activity.outcome.results', params: { count: 5 } }, '5 results')).toBe('5 wyników');
    expect(serverText({ key: 'activity.object.taskList' }, 'task list')).toBe('lista zadań');
    setLocalePreference('en');
    expect(serverText({ key: 'activity.outcome.results', params: { count: 1 } }, '1 result')).toBe('1 result');
    setLocalePreference('pl');
    expect(serverText(undefined, 'src/pay.ts')).toBe('src/pay.ts');
    expect(serverText({ key: 'activity.fromTheFuture' } as never, 'newer')).toBe('newer');
  });
});
