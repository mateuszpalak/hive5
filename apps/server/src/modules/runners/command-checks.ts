import {
  COMMAND_CHECK_LIMITS,
  runnerJobSandbox,
  DEFAULT_DEVICE_SANDBOX,
  type CommandCheckDevice,
  type CommandCheckOutcome,
  type CommandCheckReason,
  type Id,
  type RunnerClientMessage,
  type VersionFiles,
} from '@hive/contracts';
import type { ChecksOfRun } from './environments-repo.ts';
import type { RunnersRuntime } from './runtime.ts';

const refused = (reason: CommandCheckReason, detail: string): CommandCheckOutcome => ({ ok: false, reason, detail, output: null });

function blockerOf({ hub }: RunnersRuntime, { deviceId, consented }: ChecksOfRun): CommandCheckDevice['blocker'] {
  if (!consented) return 'needs_consent';
  if (!hub.isOnline(deviceId)) return 'offline';
  return hub.supportsFeature(deviceId, 'command_checks') ? null : 'device_outdated';
}

export async function commandCheckDevice(rt: RunnersRuntime, runId: Id): Promise<CommandCheckDevice | null> {
  const found = await rt.environments.checksOfRun(runId);
  if (!found) return null;
  const { deviceId, ownerId, ownerName, checks } = found;
  return { deviceId, ownerId, ownerName, commands: checks, blocker: blockerOf(rt, found) };
}

export async function runCommandChecks(rt: RunnersRuntime, runId: Id, names: string[], { cwd, commit, tree, network }: VersionFiles): Promise<CommandCheckOutcome> {
  const found = await rt.environments.checksOfRun(runId);
  const commands = found?.checks.filter((c) => names.includes(c.name)) ?? [];
  if (!found || commands.length !== names.length) return refused('unknown_name', 'The project environment has no command with this name');
  const blocker = blockerOf(rt, found);
  if (blocker) return refused(blocker, 'The device cannot run the commands');
  const device = await rt.repo.get(found.deviceId);
  const { repoId, setup, variables } = found;
  const sandbox = runnerJobSandbox(device?.sandbox ?? DEFAULT_DEVICE_SANDBOX);
  const outcome = await rt.hub.asks.checkCommands(found.deviceId, { cwd, commit, tree, network, repoId, setup, variables, commands, sandbox });
  if (outcome.ok && outcome.result.commit !== commit) return refused('no_files', 'The device answered for another version');
  return outcome;
}

interface PendingAnswer {
  deviceId: Id;
  settle(outcome: CommandCheckOutcome): void;
}

export class CommandAsks {
  readonly #pending = new Map<string, PendingAnswer>();

  ask(deviceId: Id, requestId: string, send: () => boolean): Promise<CommandCheckOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(refused('timed_out', 'The device did not answer')), COMMAND_CHECK_LIMITS.answerMs);
      timer.unref();
      const settle = (outcome: CommandCheckOutcome) => {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        resolve(outcome);
      };
      this.#pending.set(requestId, { deviceId, settle });
      if (!send()) settle(refused('offline', 'The device is offline'));
    });
  }

  onMessage(deviceId: Id, { requestId, result, error }: Extract<RunnerClientMessage, { t: 'command.result' }>): void {
    const pending = this.#pending.get(requestId);
    if (!pending || pending.deviceId !== deviceId) return;
    if (result) pending.settle({ ok: true, result });
    else pending.settle({ ok: false, reason: error?.code ?? 'could_not_start', detail: error?.message ?? 'The device returned no answer', output: error?.output ?? null });
  }

  dropDevice(deviceId: Id | null): void {
    for (const pending of [...this.#pending.values()]) if (deviceId === null || pending.deviceId === deviceId) pending.settle(refused('interrupted', 'The connection to the device was lost'));
  }
}
