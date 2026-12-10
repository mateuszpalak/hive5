import { describe, expect, it } from 'vitest';
import { remoteAgentsResponseSchema, remoteAgentTestResponseSchema } from './a2a.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-10T10:00:00.000Z';

const card = {
  name: 'Weather',
  description: 'Forecasts',
  version: '1.0.0',
  url: 'https://agents.example.com/a2a',
  protocolVersion: '0.3.0',
  provider: { organization: 'Example' },
  capabilities: { streaming: true, pushNotifications: false },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'forecast', name: 'Forecast', description: 'Weather for a city', tags: ['weather'] }],
};

const remoteAgent = {
  id: ID,
  orgId: ID,
  slug: 'weather',
  name: 'Weather',
  cardUrl: 'https://agents.example.com/.well-known/agent-card.json',
  card,
  auth: { kind: 'bearer', configured: true },
  enabled: true,
  status: 'ok',
  statusMessage: null,
  createdBy: ID,
  createdAt: AT,
  updatedAt: AT,
  lastCheckedAt: AT,
};

describe('a2a response schemas', () => {
  it('reads a remote agent as the server sends it', () => {
    expect(remoteAgentsResponseSchema.parse({ remoteAgents: [remoteAgent] }).remoteAgents[0]).toEqual(remoteAgent);
  });

  it('a broken card or an unknown status from a remote agent does not hide the list', () => {
    const parsed = remoteAgentsResponseSchema.parse({ remoteAgents: [{ ...remoteAgent, card: { name: 1 }, status: 'sleeping', auth: { kind: 'oauth' } }] });
    expect(parsed.remoteAgents[0]).toMatchObject({ card: null, status: 'invalid_card', auth: { kind: 'none' } });
  });

  it('a test result with a task in a state the client does not know', () => {
    const task = {
      id: ID,
      remoteAgentId: ID,
      orgId: ID,
      actingUserId: ID,
      taskId: 't-1',
      contextId: null,
      state: 'paused',
      input: 'hi',
      output: 'hello',
      artifacts: [],
      error: null,
      context: {},
      createdAt: AT,
      updatedAt: AT,
    };
    const parsed = remoteAgentTestResponseSchema.parse({ remoteAgent, task });
    expect(parsed.task?.state).toBe('unknown');
    expect(remoteAgentTestResponseSchema.parse({ remoteAgent, task: null }).task).toBeNull();
  });
});
