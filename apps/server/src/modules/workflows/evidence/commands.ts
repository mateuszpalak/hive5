import { clipText, type CommandCheckDevice, type CommandCheckOutcome, type EvidenceCommandCheck, type EvidenceDevice, type Id, type ResultVersionRef, type WorkflowGraph } from '@hive/contracts';
import { conflict, forbidden, sm, type ModuleContext } from '../../../sdk.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { assertCanAddEvidence } from './add.ts';
import { endCommandCheck, listCommandChecks, startCommandChecks, type CommandCheckEnd, type CommandCheckRow } from './command-store.ts';
import { parseCriteria, type ParsedCriterion } from './criteria.ts';
import { currentVersion } from './record.ts';
import { approvedDocuments, flowRunIds } from './store.ts';

const MAX_DETAIL = 2000;
const clean = (text: string | null): string | null => text?.replaceAll('\u0000', '') ?? null;

export const namedCommands = (criteria: readonly ParsedCriterion[]): string[] => [...new Set(criteria.flatMap((c) => c.deviceCheck ?? []))];

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export interface CommandEvidence {
  device: EvidenceDevice | null;
  check(name: string): EvidenceCommandCheck;
}

interface CommandEvidenceInput {
  run: RunRow;
  names: readonly string[];
  approved: boolean;
  version: ResultVersionRef | null;
  viewerId: Id | null;
  open: boolean;
}

function blockerOf(input: CommandEvidenceInput, device: CommandCheckDevice | null): EvidenceDevice['blocker'] {
  if (!input.approved) return 'not_approved';
  if (!input.version) return 'no_version';
  return device ? device.blocker : 'no_environment';
}

function wire(name: string, rows: readonly CommandCheckRow[], version: ResultVersionRef | null, device: CommandCheckDevice | null): EvidenceCommandCheck {
  const configured = device?.commands.find((c) => sameName(c.name, name)) ?? null;
  const named = rows.filter((r) => sameName(r.name, name));
  const ofVersion = named.filter((r) => r.versionId === version?.id);
  const row = ofVersion.at(-1) ?? named.at(-1);
  if (!row) {
    const reason = device && !configured ? 'unknown_name' : null;
    return {
      name,
      command: configured?.command ?? null,
      state: 'not_run',
      reason,
      detail: null,
      exitCode: null,
      output: null,
      commitSha: null,
      version: null,
      attempt: 0,
      outdated: false,
      startedByName: null,
      finishedAt: null,
    };
  }
  const { command, reason, detail, exitCode, output, commitSha, startedByName, finishedAt } = row;
  const commandChanged = device !== null && configured?.command !== command;
  return {
    ...{ name, command, reason, detail, exitCode, output, commitSha, startedByName, finishedAt },
    state: finishedAt ? 'finished' : 'running',
    version: row.version,
    attempt: named.filter((r) => r.versionId === row.versionId).length,
    outdated: ofVersion.length === 0 || commandChanged,
  };
}

export async function readCommandEvidence(ctx: ModuleContext, input: CommandEvidenceInput): Promise<CommandEvidence | null> {
  const { run, names, version } = input;
  if (!names.length) return null;
  const runners = ctx.services.optional('runners');
  const [rows, device] = await Promise.all([
    flowRunIds(ctx.db, run.id).then((ids) => listCommandChecks(ctx.db, ids)),
    version && runners ? runners.commandCheckDevice(version.runId) : Promise.resolve(null),
  ]);
  const blocker = blockerOf(input, device);
  const running = rows.some((r) => r.runId === run.id && r.finishedAt === null);
  const available = device?.commands.some((c) => names.some((name) => sameName(name, c.name))) ?? false;
  return {
    device: { blocker, ownerName: device?.ownerName ?? null, running, canRun: input.open && !running && available && blocker === null && device?.ownerId === input.viewerId },
    check: (name) => wire(name, rows, version, device),
  };
}

function endsOf(names: readonly string[], outcome: CommandCheckOutcome): Map<string, CommandCheckEnd> {
  return new Map(
    names.map((name): [string, CommandCheckEnd] => {
      if (!outcome.ok) return [name, { reason: outcome.reason, detail: clean(clipText(outcome.detail, MAX_DETAIL)), exitCode: null, output: clean(outcome.output) }];
      const result = outcome.result.commands.find((c) => c.name === name);
      const finished = result?.reason === null && result.exitCode !== null;
      return [name, { reason: finished ? null : (result?.reason ?? 'could_not_start'), detail: null, exitCode: finished ? result.exitCode : null, output: clean(result?.output ?? null) }];
    }),
  );
}

const announce = (ctx: ModuleContext, runId: Id): Promise<void> => ctx.bus.emit('workflow.evidence.changed', { runId }, { audience: { topic: `workflow.run:${runId}` } });

export interface CommandChecksInput {
  run: RunRow;
  graph: WorkflowGraph;
  user: { id: Id; name: string };
  versionId: Id;
}

export async function runEvidenceCommands(ctx: ModuleContext, input: CommandChecksInput): Promise<{ finished: Promise<void> }> {
  const { graph, user, versionId } = input;
  const document = assertCanAddEvidence(input.run, graph);
  const runners = ctx.services.optional('runners');
  const agents = ctx.services.optional('agents');
  const begun = await ctx.db.begin(async (tx) => {
    const run = await store.getRunRow(tx, input.run.id, { forUpdate: true });
    if (!run) throw conflict(sm('runAlreadyEnded'));
    assertCanAddEvidence(run, graph);
    const [approved] = await approvedDocuments(tx, run.id, document);
    const version = await currentVersion(ctx, tx, run);
    if (!approved || version?.id !== versionId) throw conflict(sm('evidenceChanged'));
    const device = await runners?.commandCheckDevice(version.runId);
    if (!device) throw conflict(sm('commandChecksUnavailable'));
    if (device.ownerId !== user.id) throw forbidden(sm('commandChecksOwnerOnly'));
    const wanted = namedCommands(parseCriteria(approved.body));
    const commands = device.commands.filter((c) => wanted.some((name) => sameName(name, c.name)));
    const files = await agents?.filesOfVersion({ orgId: run.orgId, versionId });
    if (device.blocker || !commands.length || !files) throw conflict(sm('commandChecksUnavailable'));
    if ((await listCommandChecks(tx, [run.id])).some((r) => r.finishedAt === null)) throw conflict(sm('commandChecksRunning'));
    const ids = await startCommandChecks(tx, { orgId: run.orgId, runId: run.id, version, deviceId: device.deviceId, startedBy: user, commands });
    return { run, version, files, ids };
  });
  const { run, version, files, ids } = begun;
  await announce(ctx, run.id);
  const names = [...ids.keys()];
  const finish = async (): Promise<void> => {
    const failed = (err: unknown): CommandCheckOutcome => {
      ctx.log.warn({ err, runId: run.id }, 'commands of the evidence could not be run');
      return { ok: false, reason: 'could_not_start', detail: '', output: null };
    };
    const outcome = await ctx.services.runners.runCommandChecks(version.runId, names, files).catch(failed);
    for (const [name, end] of endsOf(names, outcome)) await endCommandCheck(ctx.db, ids.get(name)!, end);
    await announce(ctx, run.id);
  };
  return { finished: finish().catch((err: unknown) => ctx.log.warn({ err, runId: run.id }, 'results of the evidence commands could not be saved')) };
}
