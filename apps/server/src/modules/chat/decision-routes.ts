import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_SCRIPT_DECISION_TIMEOUT_SECONDS,
  MAX_DECISION_POLL_SECONDS,
  createDecisionBodySchema,
  createDecisionTokenBodySchema,
  type Decision,
  type DecisionTokenInfo,
  type Id,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, unauthorized, sm, parseRequest } from '../../sdk.ts';
import { DecisionTokens, type DecisionTokenPrincipal } from './decision-tokens.ts';
import type { ChatDecisions } from './decisions.ts';
import type { Chat } from './service.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = z.object({ id: z.uuid() });
const waitQuery = z.object({ wait: z.coerce.number().int().min(0).max(MAX_DECISION_POLL_SECONDS).default(0) });

function bearer(req: FastifyRequest): string | null {
  const m = req.headers.authorization ? /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization) : null;
  return m?.[1] ?? null;
}

export function registerDecisionRoutes(ctx: ModuleContext, chat: Chat, decisions: ChatDecisions, tokens: DecisionTokens): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  const principal = async (req: FastifyRequest, reply: FastifyReply): Promise<DecisionTokenPrincipal> => {
    const raw = bearer(req);
    const found = raw ? await tokens.resolve(raw) : null;
    if (!found) {
      reply.header('www-authenticate', 'Bearer realm="hive-decisions"');
      throw unauthorized(raw ? sm('decisionTokenInvalid') : sm('decisionTokenRequired'));
    }
    DecisionTokens.require(found, 'decisions:ask');
    return found;
  };

  const channelFor = async (orgId: Id, ref: string): Promise<Id> => {
    if (UUID_RE.test(ref)) return ref;
    const name = ref.replace(/^#/, '').trim().toLowerCase();
    const [row] = await chat.db<{ id: Id }[]>`
      SELECT id FROM chat_channels
      WHERE org_id = ${orgId} AND lower(name) = ${name} AND kind IN ('public', 'private') AND archived_at IS NULL
      LIMIT 1`;
    if (!row) throw notFound(sm('channelNamedNotFound', { name }));
    return row.id;
  };

  app.post('/decisions', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply): Promise<{ decision: Decision }> => {
    const who = await principal(req, reply);
    const body = parseRequest(createDecisionBodySchema, req.body);
    const channelId = body.channel ? await channelFor(who.orgId, body.channel) : who.channelId;
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : new Date(Date.now() + (body.timeoutSeconds ?? DEFAULT_SCRIPT_DECISION_TIMEOUT_SECONDS) * 1000);
    const decision = await decisions.request({
      orgId: who.orgId,
      asker: { kind: 'user', id: who.userId, tokenId: who.tokenId, tokenChannelId: who.channelId },
      channelId,
      addressee: body.to ?? null,
      question: body.question,
      options: body.options,
      allowFreeText: body.allowFreeText,
      context: body.context ?? null,
      expiresAt,
      key: body.key ?? null,
    });
    reply.status(201);
    return { decision };
  });

  app.get('/decisions/:id', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply): Promise<{ decision: Decision }> => {
    const who = await principal(req, reply);
    const { id } = parseRequest(idParam, req.params);
    const { wait } = parseRequest(waitQuery, req.query);
    const found = await decisions.get(id);
    if (!found || found.orgId !== who.orgId || found.askedBy.kind !== 'user' || found.askedBy.id !== who.userId) throw notFound(sm('decisionRequestNotFound'));
    if (wait === 0 || found.status !== 'pending') return { decision: found };
    const abort = new AbortController();
    const onClose = () => abort.abort();
    req.raw.once('close', onClose);
    try {
      return { decision: await decisions.wait(id, { timeoutMs: wait * 1000, signal: abort.signal }) };
    } finally {
      req.raw.off('close', onClose);
    }
  });

  app.get('/decision-tokens', member, async (req): Promise<{ tokens: DecisionTokenInfo[] }> => ({
    tokens: await tokens.list(auth.user(req).id, auth.org(req).id),
  }));

  app.post('/decision-tokens', member, async (req, reply): Promise<{ token: string; info: DecisionTokenInfo }> => {
    const body = parseRequest(createDecisionTokenBodySchema, req.body);
    const created = await tokens.create(auth.user(req).id, auth.org(req).id, { name: body.name, channelId: body.channelId ?? null, expiresInDays: body.expiresInDays });
    reply.status(201);
    return created;
  });

  app.delete('/decision-tokens/:id', member, async (req) => {
    const { id } = parseRequest(idParam, req.params);
    await tokens.revoke(auth.user(req).id, auth.org(req).id, id);
    return { ok: true };
  });
}
