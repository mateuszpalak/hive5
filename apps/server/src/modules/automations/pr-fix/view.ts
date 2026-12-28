import { roleAtLeast, type DashboardDecision, type DashboardQuery, type Id, type OrgRole, type PrFix, type PrFixQuery, type PrFixSwitch, type ServerLocale } from '@hive/contracts';
import { renderServerMessage, sm, type ModuleContext } from '../../../sdk.ts';
import type { PrFixLoop } from './loop.ts';
import { reasonMessage } from './reasons.ts';
import type { FeedbackRow, FixRow } from './store.ts';

export function createPrFixViews(ctx: ModuleContext, loop: PrFixLoop) {
  const { store } = loop;

  async function nameOf(userId: Id): Promise<string> {
    const user = await ctx.identity.getUser(userId);
    return user?.name || user?.email || '';
  }

  const rendered = (locale: ServerLocale, reason: string | null) => {
    const message = reasonMessage(reason);
    return message ? renderServerMessage(locale, message) : null;
  };

  const feedbackReason = (row: FeedbackRow, locale: ServerLocale, isPayer: boolean): string | null => (row.saidByAgent && !isPayer ? null : (rendered(locale, row.reason) ?? row.reason));

  async function views(fixes: FixRow[], viewer: { userId: Id; role: OrgRole; locale: ServerLocale }): Promise<PrFix[]> {
    const ids = fixes.map((f) => f.id);
    const [attempts, feedback] = await Promise.all([store.attempts(ids), store.feedback(ids)]);
    return Promise.all(
      fixes.map(async (f): Promise<PrFix> => {
        const isPayer = f.payerId === viewer.userId;
        const open = f.state !== 'closed' && f.state !== 'stopped';
        return {
          id: f.id,
          projectId: f.projectId,
          taskId: f.taskId,
          repo: f.repo,
          number: f.prNumber,
          url: f.prUrl,
          state: f.state,
          reason: rendered(viewer.locale, f.reason),
          attemptsUsed: f.attemptsUsed,
          maxAttempts: f.maxAttempts,
          attempts: attempts
            .filter((a) => a.fixId === f.id)
            .map((a) => ({
              number: a.number,
              runId: a.runId,
              state: a.state,
              startedAt: a.startedAt,
              finishedAt: a.finishedAt,
              diffUrl: a.headAfter ? `${f.prUrl.replace(/\/pull\/\d+$/, '')}/compare/${a.headBefore}...${a.headAfter}` : null,
            })),
          feedback: feedback.filter((r) => r.fixId === f.id).map((r) => ({ id: r.id, kind: r.kind, state: r.state, label: r.label, url: r.url, reason: feedbackReason(r, viewer.locale, isPayer) })),
          payer: { name: await nameOf(f.payerId), isViewer: isPayer },
          canClose: open && (isPayer || roleAtLeast(viewer.role, 'admin')),
          updatedAt: f.updatedAt,
        };
      }),
    );
  }

  return {
    async list(orgId: Id, query: PrFixQuery, viewer: { userId: Id; role: OrgRole; locale: ServerLocale }): Promise<PrFix[]> {
      const fixes = await store.list(orgId, query);
      const visible = await Promise.all(fixes.map((f) => f.payerId === viewer.userId || ctx.services.get('agents').canReadRun(viewer.userId, f.originRunId)));
      return views(
        fixes.filter((_, i) => visible[i]),
        viewer,
      );
    },

    async one(fix: FixRow, viewer: { userId: Id; role: OrgRole; locale: ServerLocale }): Promise<PrFix> {
      return (await views([fix], viewer))[0]!;
    },

    async switchView(projectId: Id): Promise<PrFixSwitch> {
      const rows = await store.switches(projectId);
      return { projectId, people: await Promise.all(rows.map(async (r) => ({ userId: r.userId, name: await nameOf(r.userId), maxAttempts: r.maxAttempts, enabledAt: r.enabledAt }))) };
    },

    async decisions(q: DashboardQuery): Promise<DashboardDecision[]> {
      const locale = q.locale ?? 'en';
      const fixes = await store.waitingFor(q.orgId, q.userId, q.projectId ?? null);
      const attempts = await store.attempts(fixes.map((f) => f.id));
      return fixes.map((f) => {
        const runs = attempts.filter((a) => a.fixId === f.id);
        const tried = renderServerMessage(locale, sm('prFix.tried', { used: runs.length, max: f.maxAttempts }));
        return {
          key: `pr_fix:${f.id}`,
          kind: 'pr_fix',
          title: renderServerMessage(locale, sm('notify.prFixNeedsPerson', { repo: f.repo, number: f.prNumber })),
          detail: [tried, rendered(locale, f.reason)].filter(Boolean).join(' '),
          link: `/agents/runs/${runs.at(-1)?.runId ?? f.originRunId}`,
          createdAt: f.updatedAt,
          projectId: f.projectId,
          ref: { fixId: f.id, url: f.prUrl },
        };
      });
    },
  };
}
export type PrFixViews = ReturnType<typeof createPrFixViews>;
