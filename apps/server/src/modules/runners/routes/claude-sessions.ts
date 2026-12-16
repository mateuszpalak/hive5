import { z } from 'zod';
import {
  CLAUDE_SESSION_ID_RE,
  importClaudeSessionBodySchema,
  type ClaudeCliSessionsResponse,
  type ClaudeCliTranscript,
  type Id,
  type ImportClaudeSessionResponse,
  errorMessage,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { badRequest, forbidden, sm } from '../../../sdk.ts';
import type { DeviceRecord } from '../repo.ts';
import type { RunnersRuntime } from '../runtime.ts';
import { idParams } from './devices.ts';

export function registerClaudeSessionRoutes(rt: RunnersRuntime): void {
  const { ctx, hub, member } = rt;

  async function ownOnlineDevice(req: FastifyRequest): Promise<{ device: DeviceRecord; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const device = await rt.loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesClaudeCode'));
    if (!hub.isOnline(id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!hub.supportsClaudeSessions(id)) throw badRequest(sm('deviceCoreOutdated'));
    return { device, userId: user.id, orgId: org.id };
  }

  ctx.app.get('/devices/:id/claude-sessions', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<ClaudeCliSessionsResponse> => {
    const { device } = await ownOnlineDevice(req);
    try {
      return { deviceId: device.id, sessions: await hub.claudeSessions(device.id) };
    } catch (err) {
      throw badRequest(errorMessage(err));
    }
  });

  ctx.app.post(
    '/devices/:id/claude-sessions/:sessionId/import',
    { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply): Promise<ImportClaudeSessionResponse> => {
      const { device, userId, orgId } = await ownOnlineDevice(req);
      const { sessionId } = z.object({ sessionId: z.string().regex(CLAUDE_SESSION_ID_RE, 'Invalid conversation identifier') }).parse(req.params);
      const { agentId } = importClaudeSessionBodySchema.parse(req.body ?? {});
      let transcript: ClaudeCliTranscript;
      try {
        transcript = await hub.claudeTranscript(device.id, sessionId);
      } catch (err) {
        throw badRequest(errorMessage(err));
      }
      if (!transcript.messages.length) throw badRequest(sm('claudeCodeConversationNoMessagesImport'));
      const out = await ctx.services.chat.importClaudeConversation({ orgId, userId, agentId, deviceId: device.id, transcript });
      reply.code(201);
      return { ...out, truncated: transcript.truncated };
    },
  );
}
