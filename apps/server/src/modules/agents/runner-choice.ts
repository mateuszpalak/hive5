import { isUnattendedProvenance, NO_RUNNER_MARK, parseRunnerTarget, RUN_RUNNER_WAIT_MS, type AgentRunContext, type Id, type RunRunnerBlockReason, type RunRunnerQueue } from '@hive/contracts';

export interface RunnerChoiceInput {
  option: string | null | undefined;
  context: string | null | undefined;
  agent: string | null | undefined;
  ownDeviceIds: ReadonlySet<Id>;
  serverMode: boolean;
  unattended: boolean;
}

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

export function markStartMode(context: AgentRunContext, opts: { handedOff: boolean }): void {
  delete context['runnerStart'];
  const kind = context.provenance?.kind;
  const automatic = kind === 'schedule' || kind === 'webhook' || kind === 'event' || kind === 'workflow';
  if (automatic && !opts.handedOff && isUnattendedProvenance(context.provenance)) context['runnerStart'] = 'unattended';
}

export function isUnattendedStart(context: AgentRunContext): boolean {
  return context['runnerStart'] === 'unattended';
}

export function runQueue(context: Pick<AgentRunContext, 'workflowRunId' | 'automationId'>): RunRunnerQueue {
  const set = (v: unknown) => typeof v === 'string' && v.length > 0;
  return set(context.workflowRunId) || set(context.automationId) ? 'workflow' : 'chat';
}

const waitLabel = (queue: RunRunnerQueue) => (RUN_RUNNER_WAIT_MS[queue] >= 60 * 60_000 ? `${RUN_RUNNER_WAIT_MS[queue] / (60 * 60_000)} hours` : `${RUN_RUNNER_WAIT_MS[queue] / 60_000} minutes`);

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
  const fresh = opts.continuation && reason === 'wait_expired' ? ' To continue now, start it fresh in a new session on another of your devices.' : '';
  return `${why[reason]}${fresh} ${NO_RUNNER_MARK}.`;
}
