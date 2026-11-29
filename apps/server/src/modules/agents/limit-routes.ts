import { z } from 'zod';
import { chainBrakeDecisionSchema, limitPauseDecisionSchema, roleAtLeast, type Id, type LimitPause } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import type { ChainBrakes } from './chain-brake.ts';
import { getPause, latestPauseOf, listChannelPauses, settlePause } from './limit-pause.ts';
import * as repo from './repo.ts';
import type { RunManager } from './runner.ts';

const uuid = z.string().uuid('Niepoprawny identyfikator');
/** „Wznów po odnowieniu” starts a minute after the window resets (the next limits reading is fresh) */
const AFTER_RESET_MS = 60_000;
/** a pause whose reset time is unknown is retried after this */
const UNKNOWN_RESET_MS = 60 * 60_000;

/**
 * F7 / F12 routes (mounted at /api/agents):
 * - `GET /limit-pauses/channel/:channelId`, `GET /runs/:runId/limit-pause` — the pause cards
 * - `POST /limit-pauses/:id/decide {action: continue | after_reset | handed_off | cancel, handoffId?}`
 * - `GET /chain-brakes/channel/:channelId`, `POST /chain-brakes/:id/decide {action: continue | stop}`
 * - `GET /chain-settings` (members: the limits in force), `PUT /chain-settings` (admins)
 */
export function registerLimitRoutes(ctx: ModuleContext, deps: { runs: RunManager; chains: ChainBrakes }): void {
  const { app, auth, db } = ctx;
  const { runs, chains } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const access = createRunAccess(ctx);

  async function readableChannel(userId: Id, channelId: Id): Promise<void> {
    const chat = ctx.services.optional('chat');
    if (!chat || !(await chat.canRead(userId, channelId))) throw notFound('Nie znaleziono kanału');
  }

  app.get('/limit-pauses/channel/:channelId', member, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.params);
    const org = auth.org(req);
    await readableChannel(auth.user(req).id, channelId);
    return { pauses: await listChannelPauses(db, org.id, channelId) };
  });

  app.get('/limit-pauses/:id', member, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const org = auth.org(req);
    const user = auth.user(req);
    const pause = await getPause(db, id);
    const run = pause && pause.orgId === org.id ? await repo.getRun(db, pause.runId) : null;
    if (!pause || !run || !(await access.canRead(user.id, run))) throw notFound('Nie znaleziono wstrzymanej pracy');
    return { pause };
  });

  app.get('/runs/:runId/limit-pause', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const user = auth.user(req);
    const run = await repo.getRun(db, runId);
    if (!run || !(await access.canRead(user.id, run))) throw notFound('Nie znaleziono przebiegu');
    return { pause: await latestPauseOf(db, runId) };
  });

  app.post('/limit-pauses/:id/decide', member, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = limitPauseDecisionSchema.parse(req.body);
    const user = auth.user(req);
    const org = auth.org(req);
    const pause = await getPause(db, id);
    if (!pause || pause.orgId !== org.id) throw notFound('Nie znaleziono wstrzymanej pracy');
    // the person behind the run, the payer (their limit), or an admin
    if (pause.actingUserId !== user.id && pause.payerId !== user.id && !roleAtLeast(org.role, 'admin'))
      throw forbidden('Decyduje osoba, która uruchomiła agenta, osoba płacąca limitem albo administrator');
    if (pause.status !== 'pending' && !(pause.status === 'scheduled' && body.action !== 'after_reset')) throw conflict('Ta decyzja została już podjęta');
    // PLQ-436: a restart pause is continued or cancelled (no limit window to wait for)
    if (pause.reason === 'restart' && (body.action === 'after_reset' || body.action === 'handed_off')) throw badRequest('Pracę przerwaną przez restart można tylko kontynuować albo anulować');
    let settled: LimitPause | null = null;
    switch (body.action) {
      case 'continue': {
        settled = await settlePause(db, id, 'continued', { by: user.id });
        if (!settled) throw conflict('Ta decyzja została już podjęta');
        try {
          await runs.continuePaused(pause.runId, 'now', pause.reason);
        } catch (err) {
          // back to waiting: the person picks another way (e.g. the limit is already used up)
          await settlePause(db, id, pause.status, { by: null, resumeAt: pause.resumeAt, from: ['continued'] });
          throw err;
        }
        break;
      }
      case 'after_reset': {
        const at = pause.resetsAt ? new Date(new Date(pause.resetsAt).getTime() + AFTER_RESET_MS) : new Date(Date.now() + UNKNOWN_RESET_MS);
        settled = await settlePause(db, id, 'scheduled', { by: user.id, resumeAt: at.toISOString() });
        break;
      }
      case 'handed_off': {
        settled = await settlePause(db, id, 'handed_off', { by: user.id, handoffId: body.handoffId ?? null });
        if (settled) await runs.endPaused(pause.runId, 'Przekazano do wykonania innej osobie („Zleć wykonanie…”)');
        break;
      }
      case 'cancel': {
        settled = await settlePause(db, id, 'cancelled', { by: user.id });
        if (settled) await runs.endPaused(pause.runId, pause.reason === 'restart' ? 'Anulowano (praca była przerwana przez restart)' : 'Anulowano (praca była wstrzymana przy limicie)');
        break;
      }
    }
    if (!settled) throw conflict('Ta decyzja została już podjęta');
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: `agent.limit_pause.${body.action}`, target: pause.runId, data: { pauseId: id } });
    const fresh = (await getPause(db, id))!;
    await runs.emitPause(fresh);
    return { pause: fresh };
  });

  app.get('/chain-brakes/channel/:channelId', member, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.params);
    const org = auth.org(req);
    await readableChannel(auth.user(req).id, channelId);
    return { brakes: await chains.listChannel(org.id, channelId) };
  });

  app.get('/chain-brakes/:id', member, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const org = auth.org(req);
    const brake = await chains.get(id);
    if (!brake || brake.orgId !== org.id) throw notFound('Nie znaleziono');
    await readableChannel(auth.user(req).id, brake.channelId);
    return { brake };
  });

  app.post('/chain-brakes/:id/decide', member, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = chainBrakeDecisionSchema.parse(req.body);
    const org = auth.org(req);
    const brake = await chains.get(id);
    if (!brake || brake.orgId !== org.id) throw notFound('Nie znaleziono');
    return { brake: await chains.decide(id, auth.user(req).id, org.role, body.action) };
  });

  app.get('/chain-settings', member, async (req) => {
    const org = auth.org(req);
    const { channelId } = z.object({ channelId: uuid.optional() }).parse(req.query);
    const settings = await chains.settings(org.id);
    return { settings, ...(channelId ? { effective: await chains.limitsFor(org.id, channelId) } : {}) };
  });

  app.put('/chain-settings', admin, async (req) => {
    const org = auth.org(req);
    try {
      await chains.saveSettings(org.id, auth.user(req).id, req.body);
    } catch (err) {
      if (err instanceof z.ZodError) throw new HttpError(400, 'invalid_settings', 'Niepoprawne ustawienia: liczba przebiegów 1–100, udział okna 5 h 1–100%');
      throw err;
    }
    return { settings: await chains.settings(org.id) };
  });
}
