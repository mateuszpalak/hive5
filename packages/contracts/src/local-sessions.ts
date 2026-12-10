import { z } from 'zod';
import { nullableText } from './nullable-text.ts';
import type { Id, IsoDate } from './primitives.ts';

export const EXTERNAL_WORKSPACE_SOURCES = ['herdr', 'orca', 'rex'] as const;
export type ExternalWorkspaceSource = (typeof EXTERNAL_WORKSPACE_SOURCES)[number];
export const externalWorkspaceSourceSchema = z.enum(EXTERNAL_WORKSPACE_SOURCES);

export interface DeviceWorkspaceSettings {
  export: boolean;
  import: boolean;
}

export const deviceWorkspaceSettingsSchema = z.object({ export: z.boolean(), import: z.boolean() }) satisfies z.ZodType<DeviceWorkspaceSettings>;

export type DeviceHerdrSettings = DeviceWorkspaceSettings;
export const deviceHerdrSettingsSchema = deviceWorkspaceSettingsSchema;

export type DeviceIntegrationSettings = Partial<Record<ExternalWorkspaceSource, DeviceWorkspaceSettings>>;

export const deviceIntegrationSettingsSchema = z.object({
  herdr: deviceWorkspaceSettingsSchema.optional(),
  orca: deviceWorkspaceSettingsSchema.optional(),
  rex: deviceWorkspaceSettingsSchema.optional(),
}) satisfies z.ZodType<DeviceIntegrationSettings>;

export type LocalSessionStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface LocalSession {
  id: string;
  source: ExternalWorkspaceSource;
  workspace: string;
  herdrSession?: string;
  paneId: string;
  workspaceId: string;
  tabId: string;
  agent: string | null;
  title: string | null;
  status: LocalSessionStatus;
  cwd: string | null;
  focused: boolean;
}

export const LOCAL_SESSION_STATUSES = ['idle', 'working', 'blocked', 'done', 'unknown'] as const satisfies readonly LocalSessionStatus[];

export const localSessionSchema = z
  .object({
    id: z.string().min(1).max(200),
    source: externalWorkspaceSourceSchema,
    workspace: z.string().min(1).max(64).optional(),
    herdrSession: z.string().min(1).max(64).optional(),
    paneId: z.string().min(1).max(64),
    workspaceId: z.string().max(64),
    tabId: z.string().max(64),
    agent: nullableText(80),
    title: nullableText(200),
    status: z.enum(LOCAL_SESSION_STATUSES).catch('unknown'),
    cwd: nullableText(1000),
    focused: z.boolean(),
  })
  .refine((s) => (s.workspace ?? s.herdrSession) !== undefined, { message: 'workspace is required', path: ['workspace'] })
  .transform(({ workspace, herdrSession, ...rest }): LocalSession => {
    const ws = workspace ?? herdrSession ?? '';
    return rest.source === 'herdr' ? { ...rest, workspace: ws, herdrSession: ws } : { ...rest, workspace: ws };
  });

export interface DeviceLocalSessions {
  source?: ExternalWorkspaceSource;
  deviceId: Id;
  deviceName: string;
  online: boolean;
  available: boolean;
  error: string | null;
  sessions: LocalSession[];
  updatedAt: IsoDate | null;
  live?: boolean;
  version?: string | null;
  outdated?: boolean;
}

export const localSessionsQuerySchema = z.object({ source: externalWorkspaceSourceSchema.default('herdr') });

export const localSessionScreenQuerySchema = z.object({
  sessionId: z.string().min(1).max(200),
  lines: z.coerce.number().int().min(1).max(400).optional(),
  source: externalWorkspaceSourceSchema.default('herdr'),
});

export interface LocalSessionsResponse {
  devices: DeviceLocalSessions[];
}

export const localSessionScreenResponseSchema = z.looseObject({ text: z.string() });
export type LocalSessionScreenResponse = z.infer<typeof localSessionScreenResponseSchema>;

export type LocalLiveMode = 'observe' | 'control';
export const LOCAL_LIVE_MODES = ['observe', 'control'] as const satisfies readonly LocalLiveMode[];
export const LOCAL_LIVE_MAX_INPUT = 16 * 1024;
export const LOCAL_LIVE_LEASE_MS = 60_000;

const liveSize = z.number().int().min(10).max(1000);

export const localLiveAttachRequestSchema = z.object({
  sessionId: z.string().min(1).max(200),
  mode: z.enum(LOCAL_LIVE_MODES).default('observe'),
  cols: liveSize.default(120),
  rows: z.number().int().min(4).max(500).default(32),
  keepSize: z.boolean().default(false),
});
export type LocalLiveAttachRequest = z.input<typeof localLiveAttachRequestSchema>;

export const localLiveInputRequestSchema = z.object({ data: z.string().min(1).max(LOCAL_LIVE_MAX_INPUT) });
export const localLiveResizeRequestSchema = z.object({ cols: liveSize, rows: z.number().int().min(4).max(500) });

export interface LocalLiveAttachResponse {
  attachId: string;
  mode: LocalLiveMode;
  flavor: 'core' | 'legacy';
  cols: number | null;
  rows: number | null;
  resizable: boolean;
}

export type LocalLiveEndReason = 'exited' | 'removed' | 'lost' | 'slow' | 'shutdown' | 'taken_over' | 'offline' | 'expired' | (string & {});
