import {
  describeProvenance,
  payerBlockReason,
  providerLabel,
  reviewerNotice,
  toJsonObject,
  type Agent,
  type AgentRunHandle,
  type AgentRunResult,
  type JsonObject,
  type ReviewerChoice,
  type ReviewerSpec,
} from '@hive/contracts';
import { multiReviewStep } from '../multi-review.ts';
import { stepExecutor } from '../step-executors.ts';
import type { StepOutcome } from '../types.ts';
import type { ExecContext, Executor } from './context.ts';
import { artifactSpec, describeEvent, extractJsonBlock } from './output.ts';
import { parkForRunner, stepRunner } from './runner-hold.ts';
import { agentStepAuthority, buildAgentPrompt, stepAuthors, stepLongFlow, stepReviewers } from './step-setup.ts';
import { num, s, sleep } from './util.ts';

async function remoteAgentStep(ec: ExecContext, ref: { id: string; slug: string }): Promise<StepOutcome> {
  const a2a = ec.ctx.services.optional('a2a');
  if (!a2a) return { status: 'failed', error: 'The A2A module is unavailable; the remote agent cannot be called' };
  const remote = ref.id ? await a2a.getRemoteAgent(ref.id) : await a2a.getRemoteAgentBySlug(ec.run.orgId, ref.slug);
  if (!remote || remote.orgId !== ec.run.orgId) return { status: 'failed', error: `Remote agent not found: ${ref.slug || ref.id}` };
  if (!remote.enabled) return { status: 'failed', error: `Remote agent ${remote.name} is turned off` };
  const actingUserId = ec.run.actingUserId;
  if (!actingUserId) {
    return { status: 'failed', error: 'No person whose limit the agent can use: the workflow author is no longer a member of the organization. Run the workflow by hand or change the author.' };
  }
  ec.log(`Sending the task to the remote agent ${remote.name} (A2A)`);
  let lastUpdate = '';
  const task = await a2a.send({
    remoteAgentId: remote.id,
    actingUserId,
    text: buildAgentPrompt(ec),
    context: { workflowRunId: ec.run.id, workflowNodeId: ec.node.id, idempotencyKey: ec.idempotencyKey },
    signal: ec.signal,
    onUpdate: (u) => {
      const line = u.text?.trim();
      if (line && line !== lastUpdate) {
        lastUpdate = line;
        ec.log(`${remote.name}: ${line.slice(0, 500)}`);
      }
    },
  });
  await ec.setMeta({ remoteAgentId: remote.id, remoteTaskId: task.id });
  const base: JsonObject = { remoteAgentId: remote.id, remoteAgentName: remote.name, remoteTaskId: task.id, state: task.state, ...(task.contextId ? { contextId: task.contextId } : {}) };
  if (task.state === 'completed') {
    const result = task.output ?? '';
    const fields = extractJsonBlock(result) ?? {};
    const output: JsonObject = { ...fields, ...base, result };
    const spec = artifactSpec(ec.input, ec.node);
    if (spec && result.trim()) {
      const art = await ec.saveArtifact({ name: spec.name, title: spec.title, body: result, docType: spec.docType });
      output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
    }
    return { status: 'succeeded', output };
  }
  if (task.state === 'input-required' || task.state === 'auth-required') {
    const ask = task.output?.trim() || (task.state === 'auth-required' ? 'The remote agent needs authentication' : 'The remote agent asks for more information');
    return { status: 'needs_review', reason: `${remote.name}: ${ask.slice(0, 1000)}`, output: { ...base, result: task.output ?? '' } };
  }
  return { status: 'failed', error: task.error ?? `Remote agent ${remote.name} ended the task with the state ${task.state}`, output: base };
}

async function logReviewerChoice(ec: ExecContext, reviewer: ReviewerChoice): Promise<void> {
  const names = Object.fromEntries(
    (
      (await ec.ctx.services
        .optional('providers')
        ?.list()
        .catch(() => [])) ?? []
    ).map((p) => [p.id, p.name]),
  );
  ec.log(reviewerNotice(reviewer, names));
}

async function agentSucceeded(ec: ExecContext, agent: Agent, handle: AgentRunHandle, res: AgentRunResult): Promise<StepOutcome> {
  const result = res.result ?? '';
  const fields = extractJsonBlock(result) ?? {};
  const output: JsonObject = {
    ...fields,
    result,
    agentRunId: res.runId,
    agentId: agent.id,
    agentName: agent.name,
    provider: handle.provider ?? agent.provider,
    model: handle.provider !== undefined ? (handle.model ?? null) : agent.model,
    ...(handle.reviewer ? { reviewer: toJsonObject(handle.reviewer) } : {}),
  };
  const spec = artifactSpec(ec.input, ec.node);
  if (spec && result.trim()) {
    const art = await ec.saveArtifact({ name: spec.name, title: spec.title, body: result, docType: spec.docType });
    output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
  }
  return { status: 'succeeded', output };
}

export const agentExecutor: Executor = async (ec) => {
  const remoteId = s(ec.input['remoteAgentId']);
  const remoteSlug = s(ec.input['remoteAgent']);
  if (remoteId || remoteSlug) return remoteAgentStep(ec, { id: remoteId, slug: remoteSlug });
  const agents = ec.ctx.services.optional('agents');
  if (!agents) return { status: 'failed', error: 'The agents module is unavailable' };
  const agentId = s(ec.input['agentId']);
  const agentSlug = s(ec.input['agentSlug']);
  const agent = agentId ? await agents.getAgent(agentId) : agentSlug ? await agents.getAgentBySlug(ec.run.orgId, agentSlug) : null;
  if (!agent || agent.orgId !== ec.run.orgId) return { status: 'failed', error: `Agent not found: ${agentSlug || agentId || '(none chosen)'}` };
  const actingUserId = ec.run.actingUserId;
  if (!actingUserId) return { status: 'failed', error: 'No user for the agent to act for' };

  const prompt = buildAgentPrompt(ec);
  const reviewerRule = stepReviewers(ec.input);
  if (!reviewerRule.ok) return { status: 'failed', error: reviewerRule.error };
  const reviewers = reviewerRule.specs === undefined ? (agent.reviewModels ?? []) : (reviewerRule.specs ?? []);
  const singleReviewer: ReviewerSpec | null | undefined = reviewerRule.specs === undefined ? undefined : (reviewerRule.specs?.[0] ?? null);
  const authorModels = reviewers.length ? stepAuthors(ec) : [];
  const handedOff = stepExecutor(ec.run, ec.node.id);
  const authority = agentStepAuthority(ec.run);
  if (handedOff) ec.log('Another person runs the step (handoff)');
  if (!authority.onBehalfOfOwner) {
    ec.log(`Run started without the owner permissions (${describeProvenance(ec.run.provenance)}); the agent runs with the least permissions`);
  }
  const placed = await stepRunner(ec, handedOff);
  if (!placed.ok) return parkForRunner(ec, placed.hold);
  const runnerTarget = placed.runnerTarget;
  if (placed.unattended) ec.log(`Automatic start: the agent runs on the author's device (${runnerTarget.slice('device:'.length) || runnerTarget})`);
  const retries = Math.min(Math.max(num(ec.input['retries'], 0), 0), 5);
  const timeoutMin = num(ec.input['timeoutMinutes'], 0);
  const workspace = s(ec.input['workspace']) === 'none' || s(ec.input['workspace']) === 'task_worktree' ? (s(ec.input['workspace']) as 'none' | 'task_worktree') : null;
  const mode = await stepLongFlow(ec, {
    planStop: reviewers.length <= 1,
    executorUserId: handedOff?.executorUserId ?? null,
    startingRuns: Math.max(1, reviewers.length),
    providers: [s(ec.input['provider']) || agent.provider],
  });
  if (!mode.ok) return mode.outcome;
  const longFlow = mode.request;
  if (longFlow) ec.log('"Decide and report": the agent decides its own questions and reports them');
  if (reviewers.length > 1) {
    return multiReviewStep(ec, { agents, agent, specs: reviewers, prompt, actingUserId, authority, runnerTarget, handedOff, authorModels, timeoutMin, workspace, longFlow });
  }
  let lastError = 'The agent did not finish the work';
  for (let attempt = 0; attempt <= retries && !ec.signal.aborted; attempt++) {
    if (attempt > 0) {
      ec.log(`Retrying the agent run (${attempt + 1}/${retries + 1})`);
      await sleep(Math.min(2000 * attempt, 10_000), ec.signal);
    }
    ec.log(`Starting the agent ${agent.name}`);
    const agentKey = attempt === 0 ? ec.idempotencyKey : `${ec.idempotencyKey}#${attempt + 1}`;
    const handle = await agents.runAgent(agent.id, {
      prompt,
      actingUserId,
      idempotencyKey: agentKey,
      context: {
        idempotencyKey: agentKey,
        ...(ec.run.projectId ? { projectId: ec.run.projectId } : {}),
        ...(ec.run.taskId ? { taskId: ec.run.taskId } : {}),
        workflowRunId: ec.run.id,
        workflowNodeId: ec.node.id,
        provenance: authority,
        ...(authorModels.length ? { authorModels } : {}),
        ...(s(ec.input['workspace']) === 'none' || s(ec.input['workspace']) === 'task_worktree' ? { workspace: s(ec.input['workspace']) as 'none' | 'task_worktree' } : {}),
      },
      ...(s(ec.input['provider']) ? { provider: s(ec.input['provider']) } : {}),
      ...(s(ec.input['model']) ? { model: s(ec.input['model']) } : {}),
      ...(singleReviewer !== undefined ? { reviewer: singleReviewer } : {}),
      ...(longFlow ? { longFlow } : {}),
      ...(runnerTarget ? { runnerTarget } : {}),
      ...(handedOff ? { executorUserId: handedOff.executorUserId, ...(handedOff.maxTurns ? { maxTurns: handedOff.maxTurns } : {}) } : {}),
      signal: ec.signal,
    });
    const off = handle.onEvent((ev) => {
      const line = describeEvent(ev);
      if (line) ec.log(line);
    });
    ec.onCancel(() => handle.cancel('Workflow run cancelled'));
    await ec.setMeta({ agentRunId: handle.runId, agentId: agent.id });
    if (handle.reviewer) await logReviewerChoice(ec, handle.reviewer);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMin > 0) timer = setTimeout(() => void handle.cancel('Time limit exceeded'), timeoutMin * 60_000);
    const res = await handle.done;
    off();
    if (timer) clearTimeout(timer);
    if (res.status === 'succeeded') return agentSucceeded(ec, agent, handle, res);
    lastError = res.error ?? `The agent finished with the status ${res.status}`;
    if (res.status === 'cancelled') break;
    const blocked = res.status === 'failed' ? payerBlockReason(res.error) : null;
    if (blocked) {
      const payerId = handedOff?.executorUserId ?? actingUserId;
      const payingProvider = providerLabel(handle.provider ?? agent.provider);
      ec.log(
        `The step waits: ${blocked === 'limit' ? `the ${payingProvider} limit is used up` : `no connected ${payingProvider} account`} for the person whose limit the workflow uses; hand it off to someone with free limit`,
      );
      const info: JsonObject = { payerBlocked: blocked, payerId, agentRunId: res.runId, agentId: agent.id, error: lastError };
      return { status: 'blocked', output: info, meta: info };
    }
  }
  return { status: 'failed', error: lastError };
};
