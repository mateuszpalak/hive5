import {
  ambiguousPairs,
  judgePrompt,
  mergeReviews,
  multiReviewerInstructions,
  parseFindings,
  parseJudgeAnswer,
  payerBlockReason,
  renderMergedReview,
  reviewerModelLabel,
  reviewerNotice,
  type Agent,
  type AgentRunHandle,
  type AgentsService,
  type AuthorModel,
  type JsonObject,
  type MergedReview,
  type ReviewerResult,
  type ReviewerSpec,
  type LongFlowRequest,
  type RunProvenance,
} from '@hive/contracts';
import { artifactSpec, describeEvent, extractJsonBlock, type ExecContext } from './executors.ts';
import type { StepOutcome } from './types.ts';

/**
 * PLQ-541 (D52): a review step with several reviewers. One agent run per reviewer, started one
 * after another (so "different from the author" can avoid the models already taken) and awaited
 * together. Every run is paid by the same payer (D9) on its own provider's window. The reviewers
 * do not publish anything; the step merges their findings into one ranked list.
 *
 * A reviewer blocked on the payer (no account, limit used up) makes the step wait with "Hand off…"
 * and "Skip this reviewer"; the finished reviews are carried to the next attempt
 * (`meta.reviewCarry`), so only the remaining reviewers run again.
 */

/** Carried across the attempts of one review step (handoff, skip). */
export interface ReviewCarry {
  results: ReviewerResult[];
  skipped: { index: number; provider: string; model: string | null }[];
}

export function readCarry(meta: JsonObject | undefined): ReviewCarry {
  const raw = meta?.['reviewCarry'] as Partial<ReviewCarry> | undefined;
  return {
    results: Array.isArray(raw?.results) ? raw.results.filter((r) => r && r.status === 'succeeded' && typeof r.index === 'number') : [],
    skipped: Array.isArray(raw?.skipped) ? raw.skipped.filter((r) => r && typeof r.index === 'number') : [],
  };
}

const asJson = (v: unknown): JsonObject[string] => JSON.parse(JSON.stringify(v ?? null)) as JsonObject[string];
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

async function providerNames(ec: ExecContext): Promise<Record<string, string>> {
  const list =
    (await ec.ctx.services
      .optional('providers')
      ?.list()
      .catch(() => [])) ?? [];
  return Object.fromEntries(list.map((p) => [p.id, p.name]));
}

export interface MultiReviewInput {
  agents: AgentsService;
  agent: Agent;
  specs: ReviewerSpec[];
  prompt: string;
  actingUserId: string;
  authority: RunProvenance;
  runnerTarget: string;
  handedOff: { executorUserId: string; maxTurns?: number } | null;
  authorModels: AuthorModel[];
  timeoutMin: number;
  workspace: 'none' | 'task_worktree' | null;
  /** PLQ-561 (D57): the workflow run's "Decide and report" mode for the reviewer runs */
  longFlow?: LongFlowRequest | undefined;
}

export async function multiReviewStep(ec: ExecContext, input: MultiReviewInput): Promise<StepOutcome> {
  const { agents, agent, specs, actingUserId, handedOff, authorModels } = input;
  const total = specs.length;
  const names = await providerNames(ec);
  const label = (p: string, m: string | null) => reviewerModelLabel(p, m, names);
  const carry = readCarry(ec.step.meta as JsonObject | undefined);
  const results: (ReviewerResult | undefined)[] = new Array<ReviewerResult | undefined>(total);
  for (const r of carry.results) if (r.index < total) results[r.index] = r;
  for (const s of carry.skipped) if (s.index < total) results[s.index] = { index: s.index, provider: s.provider, model: s.model, status: 'skipped', findings: [] };
  const taken: AuthorModel[] = carry.results.map((r) => ({ provider: r.provider, model: r.model }));
  if (carry.results.length || carry.skipped.length) ec.log(`Carried over: ${carry.results.length} finished, ${carry.skipped.length} skipped reviewer(s)`);
  ec.log(`Review by ${total} reviewers; every run counts against its own provider's limit of the same payer`);

  const started: { index: number; handle: AgentRunHandle; off: () => void; timer?: ReturnType<typeof setTimeout> }[] = [];
  for (let i = 0; i < total; i++) {
    if (results[i]) continue;
    const key = `${ec.idempotencyKey}#r${i + 1}`;
    const handle = await agents.runAgent(agent.id, {
      prompt: `${input.prompt}\n\n${multiReviewerInstructions(i, total)}`,
      actingUserId,
      idempotencyKey: key,
      context: {
        idempotencyKey: key,
        ...(ec.run.projectId ? { projectId: ec.run.projectId } : {}),
        ...(ec.run.taskId ? { taskId: ec.run.taskId } : {}),
        workflowRunId: ec.run.id,
        workflowNodeId: ec.node.id,
        provenance: input.authority,
        ...(authorModels.length ? { authorModels } : {}),
        ...(taken.length ? { otherReviewers: [...taken] } : {}),
        ...(input.workspace ? { workspace: input.workspace } : {}),
      },
      reviewer: specs[i]!,
      ...(input.longFlow ? { longFlow: input.longFlow } : {}),
      ...(input.runnerTarget ? { runnerTarget: input.runnerTarget } : {}),
      ...(handedOff ? { executorUserId: handedOff.executorUserId, ...(handedOff.maxTurns ? { maxTurns: handedOff.maxTurns } : {}) } : {}),
      signal: ec.signal,
    });
    const provider = handle.provider ?? agent.provider;
    const model = handle.provider !== undefined ? (handle.model ?? null) : agent.model;
    taken.push({ provider, model });
    const prefix = `[${i + 1}/${total} ${label(provider, model)}]`;
    if (handle.reviewer) ec.log(`${prefix} ${reviewerNotice(handle.reviewer, names)}`);
    const off = handle.onEvent((ev) => {
      const line = describeEvent(ev);
      if (line) ec.log(`${prefix} ${line}`);
    });
    ec.onCancel(() => handle.cancel('Workflow run cancelled'));
    const timer = input.timeoutMin > 0 ? setTimeout(() => void handle.cancel('Time limit exceeded'), input.timeoutMin * 60_000) : undefined;
    started.push({ index: i, handle, off, ...(timer ? { timer } : {}) });
  }
  await ec.setMeta({ agentId: agent.id, agentRunIds: started.map((s) => s.handle.runId), agentRunId: started[0]?.handle.runId ?? carry.results[0]?.agentRunId ?? null });

  await Promise.all(
    started.map(async ({ index, handle, off, timer }) => {
      const res = await handle.done;
      off();
      if (timer) clearTimeout(timer);
      const provider = handle.provider ?? agent.provider;
      const model = handle.provider !== undefined ? (handle.model ?? null) : agent.model;
      const base = { index, provider, model, agentRunId: res.runId, ...(handle.reviewer ? { reviewer: handle.reviewer } : {}) };
      if (res.status === 'succeeded') {
        const fields = extractJsonBlock(res.result ?? '') ?? {};
        const verdict = fields['verdict'] === 'approve' || fields['verdict'] === 'request_changes' ? fields['verdict'] : null;
        results[index] = {
          ...base,
          status: 'succeeded',
          verdict,
          securityRisk: fields['securityRisk'] === true,
          blockers: count(fields['blockers']),
          majors: count(fields['majors']),
          findings: parseFindings(fields['findings']),
        };
        return;
      }
      const error = res.error ?? `The agent finished with the status ${res.status}`;
      const blocked = res.status === 'failed' ? payerBlockReason(res.error) : null;
      results[index] = { ...base, status: blocked ? 'blocked' : 'failed', findings: [], error };
    }),
  );
  if (ec.signal.aborted) return { status: 'failed', error: 'Cancelled' };
  const all = results.map((r, i) => r ?? { index: i, provider: agent.provider, model: agent.model, status: 'failed' as const, findings: [], error: 'The reviewer did not start' });

  // PLQ-414 / D9: no fallback to another account: the step waits for "Hand off…" or a person skipping the reviewer
  const blocked = all.filter((r) => r.status === 'blocked');
  if (blocked.length) {
    const reason = payerBlockReason(blocked[0]!.error) ?? 'account';
    const payerId = handedOff?.executorUserId ?? actingUserId;
    for (const r of blocked) ec.log(`[${r.index + 1}/${total} ${label(r.provider, r.model)}] waits: ${r.error ?? 'the payer cannot run it'}`);
    ec.log('The step waits: hand it off to someone with an account and free limit, or skip the blocked reviewer');
    const info: JsonObject = {
      payerBlocked: reason,
      payerId,
      agentId: agent.id,
      error: blocked.map((r) => `${label(r.provider, r.model)}: ${r.error ?? ''}`).join('; '),
      blockedReviewers: asJson(blocked.map((r) => ({ index: r.index, provider: r.provider, model: r.model, agentRunId: r.agentRunId ?? null, error: r.error ?? null }))),
      reviewers: asJson(all.map(({ findings, ...r }) => ({ ...r, findings: findings.length }))),
    };
    const nextCarry: ReviewCarry = { results: all.filter((r) => r.status === 'succeeded'), skipped: carry.skipped };
    return { status: 'blocked', output: info, meta: { ...info, reviewCarry: asJson(nextCarry) } };
  }
  const failed = all.filter((r) => r.status === 'failed');
  if (failed.length) return { status: 'failed', error: failed.map((r) => `Reviewer ${r.index + 1} (${label(r.provider, r.model)}): ${r.error ?? 'failed'}`).join('; ') };
  const done = all.filter((r) => r.status === 'succeeded');
  if (!done.length) return { status: 'failed', error: 'Every reviewer was skipped; nobody reviewed the change' };

  // D52: heuristic first; the judge only for unclear pairs in the same file, the heuristic when it is unavailable
  const pairs = ambiguousPairs(all);
  let judged: Map<string, boolean> | null = null;
  let judge: MergedReview['judge'] = 'not_needed';
  if (pairs.length) {
    judge = 'unavailable';
    if (agents.quickJudge) {
      const { system, prompt } = judgePrompt(pairs, all);
      const answer = await agents
        .quickJudge({ orgId: ec.run.orgId, payerUserId: handedOff?.executorUserId ?? actingUserId, provider: agent.provider, system, prompt, signal: ec.signal })
        .catch(() => null);
      judged = answer?.ok ? parseJudgeAnswer(answer.text, pairs) : null;
      if (judged) judge = 'used';
    }
    ec.log(judge === 'used' ? `The judge compared ${pairs.length} unclear pair(s) of findings` : `The judge was unavailable; ${pairs.length} unclear pair(s) decided by the heuristic`);
  }
  const merged = mergeReviews(all, judged ?? undefined, judge);
  const result = renderMergedReview(merged, all, authorModels, names);
  ec.log(`Merged ${done.reduce((n, r) => n + r.findings.length, 0)} findings of ${done.length} reviewers into ${merged.findings.length}; verdict: ${merged.verdict}`);
  const output: JsonObject = {
    verdict: merged.verdict,
    blockers: merged.blockers,
    majors: merged.majors,
    securityRisk: merged.securityRisk,
    findings: asJson(merged.findings),
    reviewers: asJson(all.map(({ findings, ...r }) => ({ ...r, findings: findings.length }))),
    authors: asJson(authorModels),
    judge,
    result,
    agentId: agent.id,
    agentName: agent.name,
    agentRunId: done[0]!.agentRunId ?? null,
    agentRunIds: asJson(done.map((r) => r.agentRunId).filter(Boolean)),
  };
  const spec = artifactSpec(ec.input, ec.node);
  if (spec) {
    const art = await ec.saveArtifact({ name: spec.name, title: spec.title, body: result, docType: spec.docType });
    output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
  }
  return { status: 'succeeded', output };
}
