import type { FactoryMeasure, FactoryResultList, FactoryResults, Id, IsoDate, PullRequestRunLink, ReworkCause } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { participantSql } from '../store.ts';
import { figuresOf, listBehind, summarize, type Interval, type LinkedRun, type PullRequestFigures, type TrackedPullRequest } from './figures.ts';

export interface ResultsQuery {
  orgId: Id;
  viewerId: Id;
  wholeOrg: boolean;
  from: IsoDate;
  to: IsoDate;
  projectId?: Id | 'none' | undefined;
  workflowId?: Id | undefined;
  agentId?: Id | undefined;
}

const LIST_LIMIT = 100;

type PullRequestRow = Omit<TrackedPullRequest, 'runs'>;

interface LinkRow {
  pullRequestId: Id;
  id: Id;
  workflowName: string;
  startedAt: IsoDate;
  link: PullRequestRunLink;
  originChannelId: Id | null;
  readable: boolean;
}

const wroteThePullRequest = (link: PullRequestRunLink) => link !== 'trigger';

function filterSql(db: Queryable, q: ResultsQuery) {
  if (!q.projectId && !q.workflowId && !q.agentId) return db``;
  return db`AND EXISTS (
    SELECT 1 FROM workflow_pull_request_runs l JOIN workflow_runs r ON r.id = l.run_id
    WHERE l.pull_request_id = p.id AND l.link <> 'trigger'
      ${q.projectId === 'none' ? db`AND r.project_id IS NULL` : q.projectId ? db`AND r.project_id = ${q.projectId}` : db``}
      ${q.workflowId ? db`AND r.workflow_id = ${q.workflowId}` : db``}
      ${q.agentId ? db`AND EXISTS (SELECT 1 FROM workflow_steps s WHERE s.run_id = r.id AND s.meta ->> 'agentId' = ${q.agentId}::text)` : db``})`;
}

async function pullRequestsOf(db: Queryable, q: ResultsQuery): Promise<PullRequestRow[]> {
  return db<PullRequestRow[]>`
    SELECT p.id, p.repo, p.number, p.url, p.state, p.ended_at, p.check_failed FROM workflow_pull_requests p
    WHERE p.org_id = ${q.orgId} AND (p.state = 'open' OR (p.ended_at >= ${q.from} AND p.ended_at < ${q.to})) ${filterSql(db, q)}`;
}

async function linksOf(db: Queryable, q: ResultsQuery, pullRequestIds: Id[]): Promise<LinkRow[]> {
  return db<LinkRow[]>`
    SELECT l.pull_request_id, l.link, l.origin_channel_id, r.id, r.started_at, w.name AS workflow_name, ${participantSql(db, q.viewerId)} AS readable
    FROM workflow_pull_request_runs l JOIN workflow_runs r ON r.id = l.run_id JOIN workflows w ON w.id = r.workflow_id
    WHERE l.pull_request_id = ANY(${pullRequestIds}::uuid[])`;
}

async function privateChannels(ctx: ModuleContext, links: readonly LinkRow[]): Promise<Set<Id>> {
  const ids = [...new Set(links.flatMap((l) => (l.originChannelId ? [l.originChannelId] : [])))];
  const chat = ctx.services.optional('chat');
  const channels = await Promise.all(ids.map((id) => chat?.getChannel(id).catch(() => null) ?? null));
  return new Set(ids.filter((_, i) => channels[i]?.kind !== 'public'));
}

async function runFacts(ctx: ModuleContext, orgId: Id, runIds: Id[]): Promise<Map<Id, Pick<LinkedRun, 'usedAgent' | 'pullRequests' | 'usage' | 'rework' | 'waits'>>> {
  const { db } = ctx;
  const agents = ctx.services.optional('agents');
  const [counts, rounds, waits, agentFacts] = await Promise.all([
    db<{ runId: Id; pullRequests: number; usedAgent: boolean }[]>`
      SELECT l.run_id, count(*)::int AS pull_requests,
        EXISTS (SELECT 1 FROM workflow_steps s WHERE s.run_id = l.run_id AND s.meta ? 'agentRunId' AND NOT s.meta ? 'copiedFrom') AS used_agent
      FROM workflow_pull_request_runs l WHERE l.run_id = ANY(${runIds}::uuid[]) GROUP BY l.run_id`,
    db<{ runId: Id; cause: ReworkCause; at: IsoDate }[]>`SELECT run_id, cause, at FROM workflow_rework_rounds WHERE run_id = ANY(${runIds}::uuid[])`,
    db<({ runId: Id } & Interval)[]>`
      SELECT a.run_id, a.created_at AS "from", coalesce(a.decided_at, r.finished_at) AS "to"
      FROM workflow_approvals a JOIN workflow_steps s ON s.id = a.step_id JOIN workflow_runs r ON r.id = a.run_id
      WHERE a.run_id = ANY(${runIds}::uuid[]) AND NOT s.meta ? 'copiedFrom'
      UNION ALL
      SELECT s.run_id,
        CASE WHEN s.review ? 'requestedAt' THEN (s.review ->> 'requestedAt')::timestamptz
             WHEN s.node_kind = 'human_task' THEN s.started_at
             ELSE (s.meta ->> 'waitingSince')::timestamptz END,
        coalesce((s.review ->> 'decidedAt')::timestamptz, s.finished_at, r.finished_at)
      FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
      WHERE s.run_id = ANY(${runIds}::uuid[]) AND NOT s.meta ? 'copiedFrom' AND s.started_at IS NOT NULL
        AND (s.review ? 'requestedAt' OR s.node_kind = 'human_task' OR s.meta ? 'waitingSince')`,
    agents?.usage.workflowRunFacts(orgId, runIds),
  ]);
  const facts = new Map(
    counts.map((c) => {
      const agent = agentFacts?.get(c.runId);
      return [
        c.runId,
        {
          usedAgent: c.usedAgent,
          pullRequests: c.pullRequests,
          usage: agent?.usage ?? null,
          rework: (agent?.revisedAt ?? []).map((at) => ({ cause: 'result_revised' as ReworkCause, at })),
          waits: [...(agent?.approvalWaits ?? [])],
        },
      ];
    }),
  );
  for (const { runId, ...round } of rounds) facts.get(runId)?.rework.push(round);
  for (const { runId, ...wait } of waits) facts.get(runId)?.waits.push(wait);
  return facts;
}

export async function recordedSince(db: Queryable, orgId: Id): Promise<IsoDate> {
  const [row] = await db<{ since: IsoDate }[]>`
    SELECT greatest(s.since, o.created_at) AS since FROM workflow_results_start s, orgs o WHERE o.id = ${orgId}`;
  return row!.since;
}

interface Loaded {
  since: IsoDate;
  ended: PullRequestFigures[];
  open: PullRequestRow[];
  notCounted: number;
}

async function load(ctx: ModuleContext, q: ResultsQuery): Promise<Loaded> {
  const [since, rows] = await Promise.all([recordedSince(ctx.db, q.orgId), pullRequestsOf(ctx.db, q)]);
  const links = rows.length
    ? await linksOf(
        ctx.db,
        q,
        rows.map((r) => r.id),
      )
    : [];
  const fromPrivate = q.wholeOrg ? await privateChannels(ctx, links) : new Set<Id>();
  const linksByPullRequest = Map.groupBy(links, (l) => l.pullRequestId);
  const counts = (l: LinkRow) => l.readable || (q.wholeOrg && !(l.originChannelId && fromPrivate.has(l.originChannelId)));
  const own = rows.filter((row) => linksByPullRequest.get(row.id)?.some((l) => wroteThePullRequest(l.link)));
  const counted = own.filter((row) => linksByPullRequest.get(row.id)!.every(counts));
  const partlyReadable = own.filter((row) => row.state !== 'open' && !linksByPullRequest.get(row.id)!.every(counts) && linksByPullRequest.get(row.id)!.some((l) => l.readable));
  const endedRows = counted.filter((row): row is PullRequestRow & { endedAt: IsoDate } => row.endedAt !== null);
  const runIds = [...new Set(endedRows.flatMap((row) => linksByPullRequest.get(row.id)!.map((l) => l.id)))];
  const facts = runIds.length ? await runFacts(ctx, q.orgId, runIds) : new Map<Id, never>();
  const runsOf = (id: Id): LinkedRun[] =>
    linksByPullRequest.get(id)!.map((l) => ({
      id: l.id,
      workflowName: l.workflowName,
      startedAt: l.startedAt,
      link: l.link,
      readable: l.readable,
      ...(facts.get(l.id) ?? { usedAgent: false, pullRequests: 1, usage: null, rework: [], waits: [] }),
    }));
  return {
    since,
    ended: endedRows.map((row) => figuresOf({ ...row, runs: runsOf(row.id) }, since)),
    open: counted.filter((row) => row.state === 'open'),
    notCounted: q.wholeOrg ? 0 : partlyReadable.length,
  };
}

export async function factoryResults(ctx: ModuleContext, q: ResultsQuery): Promise<FactoryResults> {
  const { since, ended, open, notCounted } = await load(ctx, q);
  return {
    scope: q.wholeOrg ? 'org' : 'mine',
    from: q.from,
    to: q.to,
    recordedSince: since,
    open: open.length,
    unchecked: open.filter((p) => p.checkFailed).length,
    notCounted,
    ...summarize(ended),
  };
}

export async function factoryResultRuns(ctx: ModuleContext, q: ResultsQuery, measure: FactoryMeasure): Promise<FactoryResultList> {
  const { ended } = await load(ctx, q);
  return listBehind(measure, ended, LIST_LIMIT);
}
