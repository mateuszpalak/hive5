import { z } from 'zod';
import type { Id } from '@hive/contracts';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { saveRunMemory } from '../lessons.ts';
import type { RunCapabilities } from '../policy.ts';
import { MEMORY_NOTE } from '../prompt.ts';
import { NO_AGENT_MEMORY, NO_PERSONAL_MEMORY, fail, ok, unavailable, type HiveToolsContext, type ToolDomain, type ToolScope } from './shared.ts';

function memoryRefusal(caps: RunCapabilities, about: 'user' | 'agent'): string | null {
  return about === 'user' && !caps.personalMemory ? NO_PERSONAL_MEMORY : about === 'agent' && !caps.agentMemory ? NO_AGENT_MEMORY : null;
}

async function isPrivateConversation(c: HiveToolsContext): Promise<boolean> {
  const channelId = c.context.channelId;
  if (!channelId) return false;
  const chat = c.services.optional('chat');
  const channel = chat ? await chat.getChannel(channelId).catch(() => null) : null;
  return !channel || channel.kind === 'dm' || channel.kind === 'group_dm';
}

function remember(s: ToolScope): ToolDefinition {
  const { c, caps } = s;
  return defineTool({
    name: 'remember',
    description:
      'Remember a lasting fact: about the user you act for (about=user, e.g. preferences), or your own conclusion for the future (about=agent: the shared agent memory, visible to the whole team that talks to you; when you do not act for your owner it is only a suggestion your owner accepts or rejects). In a private conversation (DM / group DM) an about=agent memory is only a suggestion: the person you talk to decides whether the team sees it, keeps it personal or drops it.',
    readOnly: true,
    inputSchema: z.object({
      content: z.string().min(1).max(4000),
      about: z.enum(['user', 'agent']).default('user'),
      tags: z.array(z.string().max(40)).max(10).default([]),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge) return unavailable('knowledge');
      const refused = memoryRefusal(caps, input.about);
      if (refused) return fail(refused);
      const owner = input.about === 'user' ? { kind: 'user' as const, id: c.actingUserId } : { kind: 'agent' as const, id: c.agent.id };
      const pending = owner.kind === 'agent' && (await isPrivateConversation(c));
      if (owner.kind === 'agent' && !pending) {
        const saved = await saveRunMemory(
          knowledge,
          {
            agent: c.agent,
            orgId: c.orgId,
            actingUserId: c.actingUserId,
            ownerAuthority: caps.ownerAuthority,
            content: input.content,
            tags: input.tags,
            projectId: c.context.projectId ?? null,
            sourceRunId: c.runId,
          },
          async (suggestion) => c.services.optional('agents')?.announceMemorySuggestion(suggestion),
        );
        if (saved.state === 'shared') return ok({ remembered: { id: saved.memoryId, about: input.about } });
        return ok({
          remembered: { id: saved.memoryId, about: input.about, status: 'waiting_for_owner' },
          note: 'You do not act for your owner here, so this is a suggestion: your owner accepts or rejects it on your profile, under Memory. Until then no run uses it.',
        });
      }
      const item = await knowledge.remember({
        orgId: c.orgId,
        owner,
        content: input.content,
        tags: input.tags,
        projectId: c.context.projectId ?? null,
        sourceRunId: c.runId,
        ...(pending ? { pendingFor: c.actingUserId } : {}),
      });
      if (pending)
        return ok({
          remembered: { id: item.id, about: input.about, status: 'waiting_for_person' },
          note: 'This conversation is private, so the memory is not shared yet: the person you talk to decides on your profile, under Memory ("Save for the team", "Keep personal" or "Discard"). If they are not your owner, "Save for the team" sends it to your owner as a suggestion. Tell them briefly. Until then no run uses it.',
        });
      return ok({ remembered: { id: item.id, about: input.about } });
    },
  });
}

function recall(s: ToolScope): ToolDefinition {
  const { c, caps, defaultProjectId } = s;
  return defineTool({
    name: 'recall',
    description: 'Recall remembered facts about the user and/or your own conclusions (optionally filtered by a query). Memories from the current project come first.',
    readOnly: true,
    inputSchema: z.object({
      query: z.string().max(500).optional(),
      about: z.enum(['user', 'agent', 'both']).default('both'),
      limit: z.number().int().min(1).max(50).default(15),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge) return unavailable('knowledge');
      const owners: { kind: 'user' | 'agent'; id: Id }[] = [];
      if (input.about !== 'agent' && caps.personalMemory) owners.push({ kind: 'user', id: c.actingUserId });
      if (input.about !== 'user' && caps.agentMemory) owners.push({ kind: 'agent', id: c.agent.id });
      if (owners.length === 0) return fail(input.about === 'agent' ? NO_AGENT_MEMORY : NO_PERSONAL_MEMORY);
      const sharedOnly = !caps.agentPrivateMemory;
      const items = (
        await Promise.all(
          owners.map((owner) =>
            knowledge.recall({
              orgId: c.orgId,
              owner,
              limit: input.limit,
              withoutSuggestions: true,
              ...(input.query ? { query: input.query } : {}),
              ...(owner.kind === 'agent' && sharedOnly ? { sharedOnly } : {}),
              ...(defaultProjectId ? { projectId: defaultProjectId } : {}),
            }),
          ),
        )
      ).flat();
      return ok({
        note: MEMORY_NOTE,
        memories: items.map((m) => ({ id: m.id, about: m.owner.kind, content: m.content, tags: m.tags, createdAt: m.createdAt, ...(m.projectId ? { projectId: m.projectId } : {}) })),
      });
    },
  });
}

export const memoryTools: ToolDomain = {
  tools: (s) => [remember(s), recall(s)],
};
