import { describe, expect, it } from 'vitest';
import { TaskState } from '@a2a-js/sdk';
import type { RemoteAgentTask } from '@hive/contracts';
import { buildAgentCard, cardToJson, cardToLegacyJson, CardFetchError, fetchRemoteCard, normalizeCardUrl, parseRemoteCard, skillId, summarizeCard } from '../card.ts';
import { findHandles, promptFromMessage, replyBody } from '../chat-bridge.ts';
import { authHeaders, withHeaders } from '../client.ts';
import { fromSdkState, isSettled, isTerminal, mergeArtifact, outputText, partsToText, storeArtifact, textPart } from '../mapping.ts';
import { classifyError } from '../remote.ts';
import { parseStoredCardRaw } from '../repo.ts';
import { a2aSecretBox } from '../secrets.ts';

describe('state mapping', () => {
  it('maps every SDK state', () => {
    expect(fromSdkState(TaskState.TASK_STATE_SUBMITTED)).toBe('submitted');
    expect(fromSdkState(TaskState.TASK_STATE_WORKING)).toBe('working');
    expect(fromSdkState(TaskState.TASK_STATE_INPUT_REQUIRED)).toBe('input-required');
    expect(fromSdkState(TaskState.TASK_STATE_AUTH_REQUIRED)).toBe('auth-required');
    expect(fromSdkState(TaskState.TASK_STATE_COMPLETED)).toBe('completed');
    expect(fromSdkState(TaskState.TASK_STATE_CANCELED)).toBe('canceled');
    expect(fromSdkState(TaskState.TASK_STATE_FAILED)).toBe('failed');
    expect(fromSdkState(TaskState.TASK_STATE_REJECTED)).toBe('rejected');
    expect(fromSdkState(TaskState.TASK_STATE_UNSPECIFIED)).toBe('unknown');
    expect(fromSdkState(undefined)).toBe('unknown');
    expect(fromSdkState(TaskState.UNRECOGNIZED)).toBe('unknown');
  });

  it('knows terminal and settled states', () => {
    expect(isTerminal('completed')).toBe(true);
    expect(isTerminal('input-required')).toBe(false);
    expect(isSettled('input-required')).toBe(true);
    expect(isSettled('auth-required')).toBe(true);
    expect(isSettled('working')).toBe(false);
  });
});

describe('parts', () => {
  it('renders text, data and files', () => {
    const text = partsToText([
      textPart('Hi'),
      { content: { $case: 'data', value: { a: 1 } }, metadata: undefined, filename: '', mediaType: 'application/json' },
      { content: { $case: 'url', value: 'https://x/file.pdf' }, metadata: undefined, filename: 'file.pdf', mediaType: 'application/pdf' },
      { content: { $case: 'raw', value: Buffer.from('abc') }, metadata: undefined, filename: 'a.bin', mediaType: '' },
    ]);
    expect(text).toContain('Hi');
    expect(text).toContain('"a": 1');
    expect(text).toContain('[file file.pdf (application/pdf)](https://x/file.pdf)');
    expect(text).toContain('3 B');
  });

  it('merges streamed artifact chunks and builds the output', () => {
    const list = new Map();
    mergeArtifact(list, { artifactId: 'a', name: 'Report', description: '', parts: [textPart('Part 1')], metadata: undefined, extensions: [] }, false);
    mergeArtifact(list, { artifactId: 'a', name: 'Report', description: '', parts: [textPart('Part 2')], metadata: undefined, extensions: [] }, true);
    const stored = [...list.values()].map(storeArtifact) as RemoteAgentTask['artifacts'];
    expect(stored).toEqual([{ name: 'Report', mimeType: 'text/plain', text: 'Part 1\n\nPart 2' }]);
    expect(outputText(stored, 'status')).toBe('Part 1\n\nPart 2');
    expect(outputText([], 'status')).toBe('status');
  });
});

describe('cards', () => {
  const card = buildAgentCard({
    agent: { slug: 'qa', name: 'QA', role: '', description: '', version: '', avatar: 'https://cdn/x.png' },
    org: { name: 'Org' },
    baseUrl: 'https://hive',
    endpointUrl: 'https://hive/a2a/org/qa',
    skills: [{ id: 'tests', name: 'Tests', description: 'Writes tests', tags: ['qa'], examples: ['write a test'] }],
  });

  it('builds v1.0 and v0.3 cards that parse back to the same summary', () => {
    const v1 = cardToJson(card);
    const legacy = cardToLegacyJson(card);
    expect(v1).toMatchObject({ name: 'QA', description: 'Hive5 agent "QA"', version: '1.0.0', iconUrl: 'https://cdn/x.png' });
    expect(legacy).toMatchObject({ protocolVersion: '0.3.0', url: 'https://hive/a2a/org/qa', skills: [{ examples: ['write a test'] }] });
    const a = summarizeCard(parseRemoteCard(v1));
    const b = summarizeCard(parseRemoteCard(legacy));
    expect(a).toEqual(b);
    expect(a).toMatchObject({ url: 'https://hive/a2a/org/qa', protocolVersion: '1.0', iconUrl: 'https://cdn/x.png' });
    const { supportedInterfaces: _drop, ...pure } = legacy;
    expect(summarizeCard(parseRemoteCard(pure)).protocolVersion).toMatch(/^0\.3/);
  });

  it('rejects invalid cards', () => {
    expect(() => parseRemoteCard([])).toThrow(CardFetchError);
    expect(() => parseRemoteCard({ name: 'x' })).toThrow(/endpoint|Invalid/);
    expect(() => parseRemoteCard({ name: 'x', supportedInterfaces: [{ url: 'grpc://x', protocolBinding: 'GRPC', protocolVersion: '1.0' }] })).toThrow(/JSON-RPC/);
  });

  it('normalises card URLs', () => {
    expect(normalizeCardUrl('https://a.example/agent/')).toBe('https://a.example/agent/.well-known/agent-card.json');
    expect(normalizeCardUrl('https://a.example')).toBe('https://a.example/.well-known/agent-card.json');
    expect(normalizeCardUrl('https://a.example/card.json#x')).toBe('https://a.example/card.json');
    expect(() => normalizeCardUrl('ftp://a.example')).toThrow(/http/);
  });

  it('classifies card fetch failures', async () => {
    const f =
      (status: number): typeof fetch =>
      async () =>
        new Response('{}', { status });
    await expect(fetchRemoteCard('https://x/.well-known/agent-card.json', f(401))).rejects.toMatchObject({ kind: 'auth_failed' });
    await expect(fetchRemoteCard('https://x/.well-known/agent-card.json', f(500))).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(fetchRemoteCard('https://x/.well-known/agent-card.json', f(404))).rejects.toMatchObject({ kind: 'invalid_card' });
    const dead: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(fetchRemoteCard('https://x/a.json', dead)).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('slugifies skill ids', () => {
    expect(skillId('Przegląd Kodu!')).toBe('przeglad-kodu');
    expect(skillId('---')).toBe('skill');
  });
});

describe('client helpers', () => {
  const box = a2aSecretBox('test-secret-test-secret-test-secret-123');

  it('encrypts secrets and builds auth headers', () => {
    const enc = box.encrypt('tok');
    expect(enc.$enc).not.toContain('tok');
    expect(box.decrypt(enc)).toBe('tok');
    expect(authHeaders({ kind: 'bearer', secret: enc }, box)).toEqual({ authorization: 'Bearer tok' });
    expect(authHeaders({ kind: 'api_key', headerName: 'X-Key', secret: enc }, box)).toEqual({ 'X-Key': 'tok' });
    expect(authHeaders({ kind: 'bearer' }, box)).toEqual({});
    expect(() => a2aSecretBox('other-secret-other-secret-other-sec').decrypt(enc)).toThrow();
  });

  it('decrypts a secret stored by the pre-PLQ-649 code', () => {
    const stored = { $enc: 'v1.64POOQ_u2Fcv0hKt.zHbsTiDtxO-tGzqaEf5Q9w.EbFUju3zVVqngN-JWerOww' };
    expect(a2aSecretBox('stored-ciphertext-fixture-secret-0123456789').decrypt(stored)).toBe('a2a-bearer-token');
  });

  it('adds headers without overriding the caller', async () => {
    let seen: Headers | null = null;
    const f = withHeaders(
      async (_i, init) => {
        seen = new Headers(init?.headers);
        return new Response('');
      },
      { authorization: 'Bearer a', 'x-extra': '1' },
    );
    await f('https://x', { headers: { authorization: 'Bearer b' } });
    expect(seen!.get('authorization')).toBe('Bearer b');
    expect(seen!.get('x-extra')).toBe('1');
    expect(seen!.get('user-agent')).toBe('Hive-A2A/1.0');
  });

  it('classifies transport errors', () => {
    expect(classifyError(new Error('HTTP 401 Unauthorized')).status).toBe('auth_failed');
    expect(classifyError(new TypeError('fetch failed')).status).toBe('unreachable');
    expect(classifyError(new Error('Task not found')).status).toBeNull();
  });
});

describe('chat bridge helpers', () => {
  it('finds plain handles outside code and markup', () => {
    expect(findHandles('Hey @echo-peer and @Other, mail a@b.example `@code` @[Ala](user:00000000-0000-4000-8000-000000000001)')).toEqual(['echo-peer', 'other']);
    expect(findHandles('```\n@w-bloku\n```')).toEqual([]);
  });

  it('builds the prompt and the reply', () => {
    expect(promptFromMessage('@echo-peer, do @[Ala](user:00000000-0000-4000-8000-000000000001) report', 'echo-peer')).toBe('do @Ala report');
    const base = { output: 'Wynik', error: null } as RemoteAgentTask;
    expect(replyBody('Echo', { ...base, state: 'completed' })).toBe('**Echo** · remote A2A agent\n\nWynik');
    expect(replyBody('Echo', { ...base, state: 'input-required' })).toContain('waiting for an answer');
    expect(replyBody('Echo', { ...base, state: 'failed', error: 'It broke' })).toContain('It broke');
  });
});

describe('parseStoredCardRaw', () => {
  it('reads a stored card object', () => {
    expect(parseStoredCardRaw('{"name":"Peer","skills":[{"id":"a"}],"x":null}')).toEqual({ name: 'Peer', skills: [{ id: 'a' }], x: null });
  });

  it('reads a missing, corrupt or non-object card as "no fetched card"', () => {
    for (const text of [null, '', '{not json', '[]', '"card"', '42', 'null']) expect(parseStoredCardRaw(text)).toBeNull();
  });
});
