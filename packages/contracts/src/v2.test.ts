import { describe, expect, it } from 'vitest';
import {
  createRemoteAgentBodySchema,
  embeddingInput,
  isInlineImage,
  pairingApproveBodySchema,
  runnerClientMessageSchema,
  sanitizeAttachmentName,
  searchOptionsSchema,
  workflowStepIdempotencyKey,
} from './index.ts';

const runId = '6f1c2b8e-1d4a-4c3b-9a55-0c7d2e3f4a5b';

describe('runner protocol v2', () => {
  it('still parses a hello without a protocol, so an old device gets a readable refusal', () => {
    expect(runnerClientMessageSchema.parse({ t: 'hello', runnerVersion: '0.1.0' })).toEqual({ t: 'hello', runnerVersion: '0.1.0' });
  });

  it('fills the defaults of run messages', () => {
    expect(runnerClientMessageSchema.parse({ t: 'run.done', runId, status: 'succeeded' })).toMatchObject({ result: null, error: null });
    expect(runnerClientMessageSchema.parse({ t: 'run.event', runId, event: { type: 'text_delta', text: 'a' } })).toMatchObject({ event: { text: 'a' } });
  });

  it('parses v2 hello with active runs, approvals, rejections and seq', () => {
    const hello = runnerClientMessageSchema.parse({ t: 'hello', protocol: 2, features: ['seq', 'approvals'], activeRuns: [{ runId, lastSeq: 12 }], maxConcurrentRuns: 2 });
    expect(hello).toMatchObject({ activeRuns: [{ runId, lastSeq: 12, finished: false }] });
    expect(runnerClientMessageSchema.parse({ t: 'run.approval.request', runId, requestId: 'ap_1', tool: 'Bash', input: { command: 'ls' }, title: 'Bash: ls', seq: 3 })).toMatchObject({ tool: 'Bash' });
    expect(runnerClientMessageSchema.parse({ t: 'run.rejected', runId, code: 'no_project_mapping', message: 'No path' })).toMatchObject({ code: 'no_project_mapping' });
    expect(() => runnerClientMessageSchema.parse({ t: 'run.event', runId, seq: 0, event: { type: 'x' } })).toThrow();
    expect(runnerClientMessageSchema.parse({ t: 'run.done', runId, status: 'failed', error: 'x', usage: { inputTokens: 1, outputTokens: 2 }, seq: 9 })).toMatchObject({ usage: { inputTokens: 1 } });
  });
});

describe('v2 helpers', () => {
  it('normalizes pairing codes', () => {
    expect(pairingApproveBodySchema.parse({ userCode: ' kq7m-4xpd ' }).userCode).toBe('KQ7M-4XPD');
    expect(() => pairingApproveBodySchema.parse({ userCode: 'KQ7M4XPD' })).toThrow();
  });

  it('sanitizes attachment names and detects inline images', () => {
    expect(sanitizeAttachmentName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeAttachmentName('C:\\Users\\ala\\raport "Q3".pdf')).toBe('raport _Q3_.pdf');
    expect(sanitizeAttachmentName('...')).toBe('file');
    expect(isInlineImage({ mimeType: 'image/png', size: 1000 })).toBe(true);
    expect(isInlineImage({ mimeType: 'image/svg+xml', size: 10 })).toBe(false);
    expect(isInlineImage({ mimeType: 'image/jpeg', size: 6 * 1024 * 1024 })).toBe(false);
  });

  it('builds idempotency keys and embedding inputs', () => {
    expect(workflowStepIdempotencyKey(runId, 'review', 2)).toBe(`${runId}:review:2`);
    expect(embeddingInput('query', '  how   to deploy\n the server ')).toBe('query: how to deploy the server');
  });

  it('validates search options and remote agents', () => {
    expect(searchOptionsSchema.parse({})).toEqual({ mode: 'fulltext' });
    expect(searchOptionsSchema.parse({ mode: 'hybrid', minScore: '0.4' })).toEqual({ mode: 'hybrid', minScore: 0.4 });
    expect(createRemoteAgentBodySchema.parse({ cardUrl: 'https://agent.example/.well-known/agent-card.json' })).toMatchObject({ auth: { kind: 'none' } });
    expect(() => createRemoteAgentBodySchema.parse({ cardUrl: 'not-a-url' })).toThrow();
  });
});
