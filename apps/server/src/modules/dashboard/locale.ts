import { LOCALE_HEADER, parseServerLocale, type Id, type ServerLocale } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';

export async function viewerLocale(ctx: Pick<ModuleContext, 'identity'>, req: FastifyRequest, userId: Id): Promise<ServerLocale> {
  return parseServerLocale(req.headers[LOCALE_HEADER]) ?? (await ctx.identity.localeOf(userId));
}
