import { LOCALE_HEADER, parseServerLocale, type Id, type ServerLocale } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';

/**
 * PLQ-490 (D42): the language Dashboard and Inbox cards are written in for this request: the one the
 * client shows right now (`x-hive-locale`, so "System" follows the browser), else the person's
 * saved language (English by default).
 */
export async function viewerLocale(ctx: Pick<ModuleContext, 'identity'>, req: FastifyRequest, userId: Id): Promise<ServerLocale> {
  return parseServerLocale(req.headers[LOCALE_HEADER]) ?? (await ctx.identity.localeOf(userId));
}
