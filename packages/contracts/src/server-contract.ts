import { z } from 'zod';

/**
 * PLQ-421: the client ↔ server contract revision and the server's capabilities.
 *
 * `API_CONTRACT_REVISION` is bumped only when the REST/WS contract changes **incompatibly** (a field
 * is removed or changes meaning, an endpoint the client relies on goes away). Additive changes keep
 * the revision and add a capability instead. The server announces both in `GET /api/health`, in the
 * WS `hello` frame and in the runner (`/ws/runner`) hello; clients compare on every connect.
 *
 * Servers older than revision 1 report neither field: they are treated as revision 0 with unknown
 * capabilities (the UI then behaves as before, feature by feature).
 *
 * Versioning checklist: additive + optional → keep the revision, add a capability if the UI must
 * know; removing / changing meaning → bump the revision. Never rename a capability id (clients of
 * other versions compare the strings); retire one by leaving it in the list until no client gates
 * on it.
 */
export const API_CONTRACT_REVISION = 1;

/** revision a server reports when it says nothing (built before PLQ-421) */
export const LEGACY_CONTRACT_REVISION = 0;

/**
 * Stable ids of server features a client may depend on. Order is the order they appear in health.
 * Each id names behaviour that exists on the server in this revision:
 */
export const SERVER_CAPABILITIES = [
  /** CORS allows PUT/PATCH/DELETE for the desktop webview (before: GET/HEAD/POST only) */
  'cors-methods',
  /** PLQ-407: tabs (separate conversations) in DMs: `/api/chat/channels/:id/conversations` */
  'dm-tabs',
  /** PLQ-415: per-device herdr opt-ins stored on the server (`device.herdr`, `device.settings` to the runner) */
  'herdr',
  /** agents ask with choice cards (`ask_choices`, `POST /api/chat/messages/:id/choice`) */
  'choice-cards',
  /** F7: agent runs pause at the payer's limit (`/api/agents/limit-pauses`) */
  'limit-pause',
  /** F12: the agent chain brake (`/api/agents/chain-brakes`) */
  'chain-brake',
  /** F4: steer a running agent turn (`POST /api/agents/runs/:id/steer`) */
  'chat-steer',
  /** tool approvals inside the chat (`/api/agents/approvals`) */
  'chat-approvals',
  /** search operators (`from:`, `in:`, `has:` …) in message search */
  'search-operators',
  /** agents learn from people: feedback on replies (`/api/agents/feedback`) */
  'agent-learning',
  /** idea U8: per-person sidebar groups with an org default (`/api/sidebar-layouts`) */
  'sidebar-groups',
  /** W5: per-person conversation appearance */
  'chat-appearance',
  /** text statuses for people and agents */
  'text-statuses',
  /** PLQ-428: "Always allow…" permission rules (`/api/agents/permission-rules`, `rule` on approval decisions) */
  'permission-rules',
  /** PLQ-430: autonomy levels Ask / Auto / Full (`/api/agents/autonomy`) and the "What Hive5 decided for you" log */
  'autonomy-levels',
  /** PLQ-434: stop rules (`/api/agents/stop-rules`, `stopRule` on approvals; "full access" still stops on them) */
  'stop-rules',
  /** PLQ-432: decision requests (`request_decision`, `hive ask`, `/api/chat/decisions`, decision tokens) */
  'decisions',
  /** PLQ-433: "Plan first": read-only planning, plan cards (`/api/agents/plans`), `planFirst` on agents, runs and channels */
  'plan-first',
  /** PLQ-436: Claude Code CLI conversations imported from a device (`/api/runners/devices/:id/claude-sessions`) */
  'claude-code-import',
  /** PLQ-470: live view of and typing into herdr sessions (`/api/runners/local-sessions/:id/live`) */
  'herdr-live',
  /** PLQ-451 (D36): 0..N repositories per project (`/api/projects/:id/repos`, `/api/repos`) */
  'project-repos',
  /** PLQ-452 (D36): boards in Tasks (`/api/tasks/projects/:id/boards`, `boardId` on tasks and columns) */
  'task-boards',
  /** PLQ-453 (D36): repository of a task (`repoId`), board default repositories, `repoId` on agent runs */
  'task-repos',
  /** PLQ-454 (D36): the code index per repository (`/api/knowledge/code/repos/:repoId`, `repoId`/`repo` in code search and read) */
  'code-index-repos',
  /** PLQ-455 (D36): device runs get the routed repository (`RunnerJob.repo`); devices map a local path per repository */
  'device-repo-paths',
  /** PLQ-456 (D36): a Linear team links to a board (`linearTeam` on boards); Linear issues land on the board of their team */
  'linear-boards',
  /** PLQ-457 (D36): webhooks map to a project repository (`repoId` in GitHub / Sentry payloads, `sentryProject` on repositories); gate CI checks per repository (`check@repo`) */
  'repo-webhooks',
  /** PLQ-458 (D36): file "Always allow" rules belong to one repository (`repoId` on rules and on rule options) */
  'permission-rules-repo',
  /**
   * PLQ-459 (D36): `boardId` on "Create a task from the conversation" (`GET /api/chat/task-boards`).
   * D79 retired `channel-boards` (it also meant a channel's default board, now gone), so clients
   * that still gate that UI on it hide it.
   */
  'task-board-choice',
  /** PLQ-477: org invites and member removal (`/api/orgs/:orgId/invites`, `DELETE /api/orgs/:orgId/members/:userId`) */
  'org-invites',
  /** PLQ-437: worktrees of merged PRs are removed or offered for removal (`/api/agents/worktree-cleanups`) */
  'worktree-cleanup',
  /** PLQ-528: a workflow draft from a plain-language description (`POST /api/workflows/draft`), never saved */
  'workflow-draft',
  /** PLQ-532 (D51): the org's Tailscale integration (`/api/runners/tailscale`: status, devices, one-time auth keys) */
  'tailscale',
  /** PLQ-532: the runner install command and its args for "Add VPS" (`POST /api/runners/install-command`) */
  'runner-install-command',
  /** PLQ-544 (D54): Orca sessions of a device (`source` on `/api/runners/local-sessions`, `integrations.orca` on devices) */
  'orca-import',
  /** PLQ-555 (D53): the egress allowlist of agent runs per org and project (`/api/agents/egress`) */
  'egress-allowlist',
  /** PLQ-547 (D54): Rex sessions of a device (`source=rex`, `integrations.rex`; export, import, preview and live view) */
  'rex',
  /** PLQ-545 (D54): Hive5 sessions shown in Orca (`integrations.orca.export` is stored) */
  'orca-export',
  /** PLQ-545 (D38, D54): live view of and typing into Orca terminals (`/api/runners/local-sessions/:id/live` with an `orca:` session) */
  'orca-live',
  /** PLQ-554 (D53): the device sandbox settings (`sandbox` on devices, `PATCH /api/runners/devices/:id {sandbox}`) */
  'device-sandbox',
  /** PLQ-546 (D54): "Open in Orca" on a task, the result back as a comment (`/api/runners/orca/handoffs`) */
  'orca-handoff',
  /** PLQ-562: "Network access" per agent (`network` on agents and runs, `agentExtraDomains` / `agentFullAccess` on `/api/agents/egress`) */
  'agent-network',
  /** PLQ-561 (D57): "Decide and report" per run (`longFlow` on manual runs, `GET /api/agents/runs/:runId/decisions`) */
  'decide-and-report',
  /** PLQ-561 (D57) PR 5: the advisory workflow node `decision` and the workflow's "Decide and report" default (`PUT /api/workflows/:id/long-flow`) */
  'workflow-decide-and-report',
  /** PLQ-612 (D67): continue a finished run (`POST /api/agents/runs/:id/continue`, `context.continuation` on the new run) */
  'run-continue',
  /** PLQ-617 (D67 b1 c1): "Wait for me" at the start (`waitForMe`), the person's `runEnd` settings, the resume window in `GET …/continue`, "End" (`POST /api/agents/runs/:id/release`) */
  'run-resume-window',
  /** PLQ-636 (D86): module manifests and the per-org switch of optional modules (`GET /api/modules`, `PUT /api/orgs/:orgId/modules/:id`, `modulesOff` in the WS hello, event `modules.changed`) */
  'org-modules',
  /** PLQ-631 (D89): archived projects are read-only (409 `project_archived`); `DELETE /api/projects/:id` of an archived project, event `project.deleted` */
  'project-delete',
] as const;

export const serverCapabilitySchema = z.enum(SERVER_CAPABILITIES);
export type ServerCapability = z.infer<typeof serverCapabilitySchema>;

const CAPABILITY_SET: ReadonlySet<string> = new Set(SERVER_CAPABILITIES);
export function isServerCapability(id: string): id is ServerCapability {
  return CAPABILITY_SET.has(id);
}

/** what this build of the server announces */
export interface ServerContractInfo {
  contractRevision: number;
  capabilities: ServerCapability[];
}

export function serverContractInfo(): ServerContractInfo {
  return { contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] };
}

/** PLQ-466: the support contact the server's admin configured; each field is optional */
export const supportContactSchema = z.object({
  url: z
    .string()
    .max(500)
    .regex(/^https?:\/\//i)
    .optional(),
  email: z.string().max(254).email().optional(),
});
export type SupportContact = z.infer<typeof supportContactSchema>;

/**
 * GET /api/health. Tolerant on purpose: an older server omits the contract fields and a newer one
 * may list capability ids this client does not know (they are kept as strings and ignored).
 */
export const serverHealthSchema = z.object({
  ok: z.boolean(),
  version: z.string().max(80).optional(),
  connections: z.number().int().nonnegative().optional(),
  contractRevision: z.number().int().nonnegative().optional(),
  capabilities: z.array(z.string().max(64)).max(200).optional(),
  /** PLQ-466: where people get help (`HIVE_SUPPORT_URL` / `HIVE_SUPPORT_EMAIL`); absent = not configured; a malformed one is dropped, never fails the health read */
  support: supportContactSchema.optional().catch(undefined),
});
export type ServerHealth = z.infer<typeof serverHealthSchema>;

/** the contract fields as they arrive in health or the WS hello (both optional for older servers) */
export interface AnnouncedContract {
  contractRevision?: number | undefined;
  capabilities?: readonly string[] | undefined;
}

/** What the client knows about the server it talks to. */
export interface ServerContract {
  revision: number;
  /** null = the server does not report capabilities (older than revision 1): unknown, not "none" */
  capabilities: ReadonlySet<ServerCapability> | null;
}

export function readServerContract(announced: AnnouncedContract): ServerContract {
  const revision =
    typeof announced.contractRevision === 'number' && Number.isInteger(announced.contractRevision) && announced.contractRevision >= 0 ? announced.contractRevision : LEGACY_CONTRACT_REVISION;
  const caps = Array.isArray(announced.capabilities) ? new Set(announced.capabilities.filter((c): c is ServerCapability => typeof c === 'string' && isServerCapability(c))) : null;
  return { revision, capabilities: caps };
}

/** true / false, or null when the server does not say (older server) */
export function serverHas(contract: ServerContract | null, capability: ServerCapability): boolean | null {
  if (!contract?.capabilities) return null;
  return contract.capabilities.has(capability);
}

export type ContractCompatibility =
  | { status: 'ok' }
  /** the server is older than this client needs; update the server */
  | { status: 'server-outdated'; server: number; required: number }
  /** the server is newer than this client understands; update the app */
  | { status: 'client-outdated'; server: number; client: number };

export function contractCompatibility(serverRevision: number, clientRevision: number = API_CONTRACT_REVISION): ContractCompatibility {
  if (serverRevision < clientRevision) return { status: 'server-outdated', server: serverRevision, required: clientRevision };
  if (serverRevision > clientRevision) return { status: 'client-outdated', server: serverRevision, client: clientRevision };
  return { status: 'ok' };
}

/** capabilities this client knows and the server lacks (empty when the server does not say) */
export function missingCapabilities(contract: ServerContract): ServerCapability[] {
  const caps = contract.capabilities;
  if (!caps) return [];
  return SERVER_CAPABILITIES.filter((c) => !caps.has(c));
}
