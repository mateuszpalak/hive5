import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const BROWSER_CHECK_LIMITS = {
  steps: 40,
  screenshotsPerView: 4,
  waitMs: 10_000,
  path: 2000,
  target: 300,
  text: 5000,
  name: 80,
  findings: 50,
  screenshotBytes: 675_000,
  recordingBytes: 6 * 1024 * 1024,
  recordingPartBytes: 512 * 1024,
  timeoutMs: 150_000,
} as const;

export const BROWSER_VIEWPORTS = ['desktop', 'phone'] as const;
export type BrowserViewport = (typeof BROWSER_VIEWPORTS)[number];

export const BROWSER_PHASES = ['before', 'after'] as const;
export type BrowserPhase = (typeof BROWSER_PHASES)[number];

export const BROWSER_KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'] as const;

const L = BROWSER_CHECK_LIMITS;
const target = z.string().min(1).max(L.target).describe('visible text, label or placeholder of the element, or "css=<selector>"');

export const browserStepSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('open'), path: z.string().min(1).max(L.path).describe('path in the application, e.g. "/orders"') }),
  z.object({ do: z.literal('click'), target }),
  z.object({ do: z.literal('type'), target, text: z.string().max(L.text).describe('replaces what the field holds; for a list, the option') }),
  z.object({ do: z.literal('press'), key: z.enum(BROWSER_KEYS) }),
  z.object({ do: z.literal('wait'), ms: z.number().int().min(0).max(L.waitMs).optional(), text: z.string().min(1).max(L.target).optional().describe('wait until the page shows this text') }),
  z.object({ do: z.literal('screenshot'), name: z.string().min(1).max(L.name).optional(), fullPage: z.boolean().optional() }),
]);
export type BrowserStep = z.infer<typeof browserStepSchema>;

export interface BrowserCheckRequest {
  steps: BrowserStep[];
  viewports: BrowserViewport[];
  record?: boolean;
}

export const DEVICE_BROWSER_REASONS = ['invalid', 'not_ready', 'not_enabled', 'no_browser', 'could_not_start', 'unsupported', 'busy', 'ended', 'timed_out'] as const;
export const BROWSER_REASONS = [...DEVICE_BROWSER_REASONS, 'needs_consent', 'environment_changed', 'environment_starting', 'environment', 'offline', 'device_outdated'] as const;
export type BrowserReason = (typeof BROWSER_REASONS)[number];

const failedRequestSchema = z.object({
  method: z.string().max(20),
  url: z.string().max(L.path),
  status: z.number().int().nullable(),
  error: z.string().max(L.path).nullable(),
  blocked: z.boolean(),
});
export type BrowserFailedRequest = z.infer<typeof failedRequestSchema>;

const recordingFields = {
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  durationMs: z.number().int().positive().max(600_000),
  cut: z.boolean(),
};

const pageFields = {
  address: z.string().max(L.path),
  title: z.string().max(L.path),
  consoleErrors: z.array(z.string().max(L.path)).max(L.findings),
  failedRequests: z.array(failedRequestSchema).max(L.findings),
  stepError: z.object({ step: z.number().int().positive(), message: z.string().max(L.path) }).nullable(),
};

export const deviceBrowserResultSchema = z.object({
  browser: z.string().max(200),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .nullable(),
  uncommitted: z.boolean().nullable(),
  views: z
    .array(
      z.object({
        viewport: z.enum(BROWSER_VIEWPORTS),
        ...pageFields,
        text: z.string().max(20_000),
        controls: z.array(z.string().max(500)).max(200),
        recording: z.object({ ...recordingFields, bytes: z.number().int().positive() }).nullish(),
      }),
    )
    .min(1)
    .max(BROWSER_VIEWPORTS.length),
});
export type DeviceBrowserResult = z.infer<typeof deviceBrowserResultSchema>;

export const deviceBrowserErrorSchema = z.object({ code: tolerantEnum(DEVICE_BROWSER_REASONS, 'could_not_start'), message: z.string().max(2000) });

export const deviceScreenshotSchema = z.object({
  viewport: z.enum(BROWSER_VIEWPORTS),
  name: z.string().max(200),
  address: z.string().max(L.path),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  mimeType: z.literal('image/webp'),
  dataBase64: z
    .string()
    .min(1)
    .max(Math.ceil(L.screenshotBytes / 3) * 4),
});
export type DeviceScreenshot = z.infer<typeof deviceScreenshotSchema>;

export const deviceRecordingPartSchema = z.object({
  viewport: z.enum(BROWSER_VIEWPORTS),
  dataBase64: z
    .string()
    .min(1)
    .max(Math.ceil(L.recordingPartBytes / 3) * 4),
});

export interface DeviceRecording {
  viewport: BrowserViewport;
  width: number;
  height: number;
  durationMs: number;
  cut: boolean;
  video: Uint8Array;
}

export type BrowserCheckOutcome = { ok: true; result: DeviceBrowserResult; screenshots: DeviceScreenshot[]; recordings: DeviceRecording[] } | { ok: false; reason: BrowserReason; detail: string };

export interface EvidenceScreenshot {
  fileId: Id;
  name: string;
  address: string;
  width: number;
  height: number;
  url: string;
}

export interface EvidenceRecording {
  fileId: Id;
  width: number;
  height: number;
  durationMs: number;
  cut: boolean;
  url: string;
}

export type BrowserPageFindings = Pick<DeviceBrowserResult['views'][number], 'address' | 'title' | 'consoleErrors' | 'failedRequests' | 'stepError'>;

export interface EvidenceBrowserCheck {
  id: Id;
  phase: BrowserPhase;
  viewport: BrowserViewport;
  reason: BrowserReason | null;
  detail: string | null;
  browser: string | null;
  commitSha: string | null;
  uncommitted: boolean | null;
  page: BrowserPageFindings | null;
  screenshots: EvidenceScreenshot[];
  recording: EvidenceRecording | null;
  authorName: string;
  agentRunId: Id;
  outdated: boolean;
  createdAt: IsoDate;
}

export const evidenceBrowserCheckSchema = conforms<EvidenceBrowserCheck>()(
  z.object({
    id: idSchema,
    phase: z.enum(BROWSER_PHASES),
    viewport: z.enum(BROWSER_VIEWPORTS),
    reason: tolerantEnum(BROWSER_REASONS, 'could_not_start').nullable(),
    detail: z.string().nullable(),
    browser: z.string().nullable(),
    commitSha: z.string().nullable(),
    uncommitted: z.boolean().nullable(),
    page: z.object(pageFields).nullable(),
    screenshots: z.array(z.object({ fileId: idSchema, name: z.string(), address: z.string(), width: z.number(), height: z.number(), url: z.string().startsWith('/api/') })),
    recording: z
      .object({ fileId: idSchema, ...recordingFields, url: z.string().startsWith('/api/') })
      .nullable()
      .default(null),
    authorName: z.string(),
    agentRunId: idSchema,
    outdated: z.boolean(),
    createdAt: isoDateSchema,
  }),
);

export interface RecordBrowserCheckInput {
  orgId: Id;
  runId: Id;
  agentRunId: Id;
  agentName: string;
  criterionId: string;
  phase: BrowserPhase;
  viewports: BrowserViewport[];
  outcome: BrowserCheckOutcome;
}

export type RecordBrowserCheckResult = { recorded: true } | { recorded: false; reason: 'not_used' | 'unknown_criterion' | 'too_many'; criteria: string[] };
