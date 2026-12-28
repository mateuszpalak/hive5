import { DEFAULT_PROVIDER, tallyShare, tallyWindowShare } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { FixRow, FixStore } from './store.ts';

export async function withinPayerShare(ctx: ModuleContext, store: FixStore, fix: FixRow): Promise<boolean> {
  const agents = ctx.services.get('agents');
  const [agent, limits] = await Promise.all([agents.getAgent(fix.agentId), agents.chainLimits(fix.orgId)]);
  if (fix.attemptsUsed >= limits.maxRuns) return false;
  const provider = agent?.provider || DEFAULT_PROVIDER;
  const stored = await ctx.services
    .optional('providers')
    ?.latestLimits([fix.payerId], provider)
    .catch(() => null);
  const window = stored?.get(fix.payerId)?.windows.find((w) => w.id === 'five_hour');
  if (typeof window?.usedPercent !== 'number') return true;
  const tally = tallyWindowShare(fix.limitWindows[provider], { usedPercent: window.usedPercent, resetsAt: window.resetsAt });
  await store.saveWindows(fix.id, { ...fix.limitWindows, [provider]: tally });
  return tallyShare(tally) < limits.maxFiveHourPercent;
}
