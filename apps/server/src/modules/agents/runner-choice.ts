import { isUnattendedProvenance, NO_RUNNER_MARK, parseRunnerTarget, RUN_RUNNER_WAIT_MS, type AgentRunContext, type Id, type RunRunnerBlockReason, type RunRunnerQueue } from '@hive/contracts';

/**
 * PLQ-573 (D60): the agents module's side of `resolveRunRunner` (contracts/run-runner.ts): which
 * choice a run carries, its start mode and wait queue, and the text of a blocked run. Pure.
 */

/** Where the run's choice comes from (the first one present wins). */
export interface RunnerChoiceInput {
  /** `RunAgentOptions.runnerTarget`: the caller's choice (run form, conversation, task, handoff, workflow node) */
  option: string | null | undefined;
  /** `context.runnerTarget`: a carried choice (a revision / follow-up turn runs where its source ran) */
  context: string | null | undefined;
  /** the agent's stored `runnerTarget` (before D60 a device or `server`; new agents: `my-device`) */
  agent: string | null | undefined;
  /** the payer's own devices (c1): a carried or stored device of someone else is not a choice */
  ownDeviceIds: ReadonlySet<Id>;
  /** the transitional server mode (h2, HIVE_LEGACY_SERVER_RUNTIME) is on */
  serverMode: boolean;
  /** an unattended start (`isUnattendedProvenance`, b1) */
  unattended: boolean;
}

/**
 * The `choice` passed to `resolveRunRunner` (null = no choice: the person's preferred device, then
 * any of their online devices, d1).
 *
 * - The caller's option is taken as is, except `server` once the server mode is off: stored
 *   settings that still say `server` (a conversation's runner, a team default runner, a handoff
 *   decided before D60) then mean "no choice", so nobody has to rewrite them (decision on PLQ-573).
 *   An unattended start keeps `server` and is therefore refused (`server_disabled`, or the sandbox
 *   requirement in the server mode) instead of moving to a device without the b1 check.
 * - Unattended starts come with their device chosen by workflows / automations (PLQ-574); the
 *   carried and the agent's own setting are not used for them.
 * - A carried choice (`context.runnerTarget`) counts only when it is `server` (server mode on) or a
 *   device of the payer: a revision asked for by another person runs on that person's devices.
 * - The agent's own setting counts only while the server mode is on (a pre-D60 `server` or one of
 *   the payer's devices); once it is off an agent names requirements, not a device (D60, d1).
 */
export function runnerChoice(input: RunnerChoiceInput): string | null {
  const option = input.option?.trim();
  if (option) {
    const target = parseRunnerTarget(option);
    if (target?.kind === 'server' && !input.serverMode && !input.unattended) return null;
    return option;
  }
  if (input.unattended) return null;
  const carried = input.context?.trim();
  if (carried) {
    const target = parseRunnerTarget(carried);
    if (target?.kind === 'server' && input.serverMode) return carried;
    if (target?.kind === 'device' && input.ownDeviceIds.has(target.deviceId)) return carried;
  }
  const stored = input.agent?.trim();
  if (stored && input.serverMode) {
    const target = parseRunnerTarget(stored);
    if (target?.kind === 'server') return stored;
    if (target?.kind === 'device' && input.ownDeviceIds.has(target.deviceId)) return stored;
  }
  return null;
}

/**
 * b1: does the run start unattended (schedule, webhook, event, or without the owner's authority)?
 * Decided by `isUnattendedProvenance` (run-where.ts, the rule workflows and automations use since
 * PLQ-574) on the provenance the caller gave, before the agents module derives the run's own
 * provenance (which also says "not on behalf of the owner" for a person calling someone else's
 * agent: that is attended). Only a schedule, webhook, event or workflow provenance counts (a
 * person's or an agent's start carried over from another run, e.g. by a handoff, is attended), and
 * a handed-off run is attended: its executor accepted it (as `workflows/executors.ts` decides).
 * Stored as `context.runnerStart` so `resume` checks the same way.
 */
export function markStartMode(context: AgentRunContext, opts: { handedOff: boolean }): void {
  delete context['runnerStart'];
  const kind = context.provenance?.kind;
  const automatic = kind === 'schedule' || kind === 'webhook' || kind === 'event' || kind === 'workflow';
  if (automatic && !opts.handedOff && isUnattendedProvenance(context.provenance)) context['runnerStart'] = 'unattended';
}

/** b1: the run was marked unattended when it started (`markStartMode`) */
export function isUnattendedStart(context: AgentRunContext): boolean {
  return context['runnerStart'] === 'unattended';
}

/** a1: how long the run waits for a device: workflow steps and automations 24 h, everything else 30 min */
export function runQueue(context: Pick<AgentRunContext, 'workflowRunId' | 'automationId'>): RunRunnerQueue {
  const set = (v: unknown) => typeof v === 'string' && v.length > 0;
  return set(context.workflowRunId) || set(context.automationId) ? 'workflow' : 'chat';
}

const waitLabel = (queue: RunRunnerQueue) => (RUN_RUNNER_WAIT_MS[queue] >= 60 * 60_000 ? `${RUN_RUNNER_WAIT_MS[queue] / (60 * 60_000)} hours` : `${RUN_RUNNER_WAIT_MS[queue] / 60_000} minutes`);

/**
 * The error of a run no device could take (a1). It contains `NO_RUNNER_MARK`, so
 * `payerBlockReason` says `no_runner` and the chat, the run page and workflow steps offer
 * "Hand off…" (D9: never a silent move to someone else or to the server).
 */
export function runnerBlockedError(reason: RunRunnerBlockReason | 'wait_expired', queue: RunRunnerQueue = 'chat', opts: { continuation?: boolean } = {}): string {
  const why: Record<RunRunnerBlockReason | 'wait_expired', string> = {
    no_device: 'You have no device to run it on: add one in Settings → Devices (the Hive5 app or a VPS), or hand it off ("Hand off…").',
    wait_expired: `None of your devices came online within ${waitLabel(queue)}, so the run did not start. Start the Hive5 app on a device and run it again, or hand it off ("Hand off…").`,
    needs_sandbox: 'None of your devices has a working sandbox, which a run started by a schedule, webhook or event needs. Turn the sandbox on for a device, or hand it off ("Hand off…").',
    needs_network_restriction: 'None of your devices restricts the network, which a run started by a schedule, webhook or event needs. Update the Hive5 app on a device, or hand it off ("Hand off…").',
    server_disabled: 'Agents do not run on this server any more, and this run was set to run on the server. Choose one of your devices, or hand it off ("Hand off…").',
    device_unavailable: 'The chosen device is not one of yours (or it was removed). Choose one of your devices, or hand it off ("Hand off…").',
    invalid_choice: 'The chosen runner is not valid. Choose one of your devices, or hand it off ("Hand off…").',
  };
  // PLQ-612 (D67, g1): a continuation that waited for its source's device can start over elsewhere
  const fresh = opts.continuation && reason === 'wait_expired' ? ' To continue now, start it fresh in a new session on another of your devices.' : '';
  return `${why[reason]}${fresh} ${NO_RUNNER_MARK}.`;
}
