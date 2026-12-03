import {
  NO_RUNNER_MARK,
  parseRunnerTarget,
  RUN_RUNNER_WAIT_MS,
  type AgentRunContext,
  type Id,
  type RunProvenance,
  type RunRunnerBlockReason,
  type RunRunnerQueue,
  type RunStartMode,
} from '@hive/contracts';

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
  /** an unattended start (schedule, webhook, event without owner authority) */
  unattended: boolean;
}

/**
 * The `choice` passed to `resolveRunRunner` (null = no choice: the person's preferred device, then
 * any of their online devices, d1).
 *
 * - The caller's option is taken as is, except `server` once the server mode is off: stored
 *   settings that still say `server` (a conversation's runner, a team default runner, a handoff
 *   decided before D60) then mean "no choice", so nobody has to rewrite them (decision on PLQ-573).
 *   An unattended start keeps `server` (workflows and automations still force it until PLQ-574) and
 *   is therefore blocked `server_disabled` instead of moving to a device without the sandbox check.
 * - A carried choice (`context.runnerTarget`) counts only when it is `server` (server mode on) or a
 *   device of the payer: a revision asked for by another person runs on that person's devices.
 * - The agent's own setting counts only while the server mode is on (a pre-D60 `server` or one of
 *   the payer's devices); once it is off an agent names requirements, not a device (D60, d1).
 * - While the server mode is on, an unattended start runs on the server as before D60 (least
 *   privilege: never on a person's device without the sandbox check of b1, which PLQ-574 adds).
 */
export function runnerChoice(input: RunnerChoiceInput): string | null {
  if (input.unattended && input.serverMode) return 'server';
  const option = input.option?.trim();
  if (option) {
    const target = parseRunnerTarget(option);
    if (target?.kind === 'server' && !input.serverMode && !input.unattended) return null;
    return option;
  }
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
 * b1: a start without a person behind it (schedule, webhook, event; a workflow started that way).
 * The same notion `workflows/executors.ts` and `automations/engine.ts` use to force `server`
 * today: no owner authority.
 */
export function isUnattended(provenance: RunProvenance | null | undefined): boolean {
  if (!provenance || provenance.onBehalfOfOwner) return false;
  return provenance.kind === 'schedule' || provenance.kind === 'webhook' || provenance.kind === 'event' || provenance.kind === 'workflow';
}

/** a1: how long the run waits for a device: workflow steps and automations 24 h, everything else 30 min */
export function runQueue(context: Pick<AgentRunContext, 'workflowRunId' | 'automationId'>): RunRunnerQueue {
  const set = (v: unknown) => typeof v === 'string' && v.length > 0;
  return set(context.workflowRunId) || set(context.automationId) ? 'workflow' : 'chat';
}

/** The start mode passed to `resolveRunRunner`. */
export function runStartMode(unattended: boolean, choice: string | null, serverMode: boolean): RunStartMode {
  // h2: while the server mode is on, an unattended start forced to `server` (until PLQ-574) runs
  // there as it did before D60 (the transitional unsandboxed exception, D53); everything else
  // unattended needs a device with a sandbox and the network restriction (b1)
  if (unattended && serverMode && choice !== null && parseRunnerTarget(choice)?.kind === 'server') return 'attended';
  return unattended ? 'unattended' : 'attended';
}

const waitLabel = (queue: RunRunnerQueue) => (RUN_RUNNER_WAIT_MS[queue] >= 60 * 60_000 ? `${RUN_RUNNER_WAIT_MS[queue] / (60 * 60_000)} hours` : `${RUN_RUNNER_WAIT_MS[queue] / 60_000} minutes`);

/**
 * The error of a run no device could take (a1). It contains `NO_RUNNER_MARK`, so
 * `payerBlockReason` says `no_runner` and the chat, the run page and workflow steps offer
 * "Hand off…" (D9: never a silent move to someone else or to the server).
 */
export function runnerBlockedError(reason: RunRunnerBlockReason | 'wait_expired', queue: RunRunnerQueue = 'chat'): string {
  const why: Record<RunRunnerBlockReason | 'wait_expired', string> = {
    no_device: 'You have no device to run it on: add one in Settings → Devices (the Hive5 app or a VPS), or hand it off ("Hand off…").',
    wait_expired: `None of your devices came online within ${waitLabel(queue)}, so the run did not start. Start the Hive5 app on a device and run it again, or hand it off ("Hand off…").`,
    needs_sandbox: 'None of your devices has a working sandbox, which a run started by a schedule, webhook or event needs. Turn the sandbox on for a device, or hand it off ("Hand off…").',
    needs_network_restriction: 'None of your devices restricts the network, which a run started by a schedule, webhook or event needs. Update the Hive5 app on a device, or hand it off ("Hand off…").',
    server_disabled: 'Agents do not run on this server any more, and this run was set to run on the server. Choose one of your devices, or hand it off ("Hand off…").',
    device_unavailable: 'The chosen device is not one of yours (or it was removed). Choose one of your devices, or hand it off ("Hand off…").',
    invalid_choice: 'The chosen runner is not valid. Choose one of your devices, or hand it off ("Hand off…").',
  };
  return `${why[reason]} ${NO_RUNNER_MARK}.`;
}
