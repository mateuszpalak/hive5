import { z } from 'zod';
import { CANVAS_MAX_BYTES, CANVAS_MCP_TOOLS, type Actor, type CanvasDocument, type Id } from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';
import { HttpError } from '../../sdk.ts';
import type { CanvasServiceImpl } from './service.ts';
import type { CanvasAgentToolsInput } from './types.ts';

/** `canvas_append` (CANVAS_MCP_TOOLS.append). */
export const CANVAS_APPEND_TOOL = CANVAS_MCP_TOOLS.append;

const ok = (value: unknown): ToolResult => ({ content: JSON.parse(JSON.stringify(value ?? null)) as never });
const fail = (message: string): ToolResult => ({ content: message, isError: true });

const channelIdArg = z.string().uuid().optional().describe('channel (by default the channel you work in)');

function summary(c: CanvasDocument) {
  return { channelId: c.channelId, title: c.title, revision: c.revision, updatedAt: c.updatedAt, updatedBy: c.updatedBy };
}

/**
 * Agent tools of the channel canvas. The run acts for `actingUserId`: reads need their read access
 * to the channel, writes their write access (archived channels are read-only). Writes are recorded
 * as the agent.
 */
export function buildCanvasTools(service: CanvasServiceImpl, input: CanvasAgentToolsInput): ToolDefinition[] {
  const agent: Actor = { kind: 'agent', id: input.agentId };

  const resolve = async (channelId: Id | undefined, mode: 'read' | 'write'): Promise<Id | ToolResult> => {
    const id = channelId ?? input.channelId ?? null;
    if (!id) return fail('I do not know which channel you mean; give channelId.');
    if (!(await service.orgEnabled(input.orgId))) return fail('The channel document is turned off in this organization.');
    try {
      const channel = mode === 'read' ? await service.assertRead(input.actingUserId, id, input.orgId) : await service.assertWrite(input.actingUserId, id, input.orgId);
      if (input.onlyRunChannelOrPublic && id !== input.channelId && channel.kind !== 'public') {
        return fail('This run has access only to the document of its own conversation and public channels; it was started by a webhook, an event or someone other than the owner.');
      }
      return id;
    } catch (err) {
      return fail(err instanceof HttpError ? err.message : 'No access to the channel.');
    }
  };

  const guard = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err instanceof HttpError ? err.message : `Channel document error: ${(err as Error).message}`);
    }
  };

  return [
    defineTool({
      name: CANVAS_MCP_TOOLS.get,
      description:
        'Read the channel document (canvas): the shared markdown note of the channel (plan, agreements, timeline). Returns the content and the version number (revision); pass it later as expectedRevision in canvas_set.',
      readOnly: true,
      inputSchema: z.object({ channelId: channelIdArg }),
      handler: async ({ channelId }) =>
        guard(async () => {
          const id = await resolve(channelId, 'read');
          if (typeof id !== 'string') return id;
          const c = await service.get(id);
          return ok({ ...summary(c), body: c.body });
        }),
    }),
    defineTool({
      name: CANVAS_MCP_TOOLS.set,
      description:
        'Replace the whole content of the channel document (markdown). Requires expectedRevision from canvas_get: if someone changed the document in the meantime, the write is refused and you get the current version; merge the changes and try again. To add a few lines use canvas_append.',
      readOnly: false,
      inputSchema: z.object({
        channelId: channelIdArg,
        body: z.string().max(CANVAS_MAX_BYTES).describe('the full new content of the document (markdown)'),
        title: z.string().max(200).optional().describe('document title (unchanged when omitted)'),
        expectedRevision: z.number().int().min(0).describe('the revision from canvas_get your change is based on'),
      }),
      handler: async ({ channelId, body, title, expectedRevision }) =>
        guard(async () => {
          const id = await resolve(channelId, 'write');
          if (typeof id !== 'string') return id;
          const res = await service.set(id, { body, expectedRevision, ...(title !== undefined ? { title } : {}) }, agent);
          if (!res.ok) {
            return {
              isError: true,
              content: ok({
                error: 'canvas_conflict',
                message: `The document changed in the meantime (expected version ${expectedRevision}, current: ${res.conflict.current.revision}). Merge your changes with the current content and save with expectedRevision=${res.conflict.current.revision}.`,
                current: { ...summary(res.conflict.current), body: res.conflict.current.body },
              }).content,
            } as ToolResult;
          }
          return ok({ saved: true, ...summary(res.canvas) });
        }),
    }),
    defineTool({
      name: CANVAS_APPEND_TOOL,
      description:
        'Append markdown at the end of the channel document or at the end of the section with the given heading (e.g. section: "Timeline"; a missing section is added). Needs no version number, so it is safe when several people work at the same time.',
      readOnly: false,
      inputSchema: z.object({
        channelId: channelIdArg,
        text: z.string().min(1).max(20_000).describe('markdown to append, e.g. "- 14:05 deployed the fix"'),
        section: z.string().max(200).optional().describe('heading of the section to append to'),
      }),
      handler: async ({ channelId, text, section }) =>
        guard(async () => {
          const id = await resolve(channelId, 'write');
          if (typeof id !== 'string') return id;
          const c = await service.append(id, { text, section: section ?? null }, agent);
          return ok({ saved: true, ...summary(c) });
        }),
    }),
  ];
}
