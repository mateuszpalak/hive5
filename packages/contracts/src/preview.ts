import { z } from 'zod';

export const PREVIEW_LIMITS = {
  openMs: 60 * 60_000,
  perDevice: 3,
  perServer: 50,
  connections: 32,
  webSockets: 12,
  requestsAtOnce: 100,
  requestBytes: 20 * 1024 * 1024,
  responseBytes: 200 * 1024 * 1024,
} as const;

export const DEVICE_PREVIEW_END_REASONS = ['not_ready', 'app_ended', 'expired', 'busy', 'closed'] as const;
export type DevicePreviewEndReason = (typeof DEVICE_PREVIEW_END_REASONS)[number];

export const PREVIEW_REFUSALS = ['not_configured', 'unsafe_address', 'no_application', 'needs_consent', 'environment_changed', 'offline', 'device_outdated'] as const;
export type PreviewRefusal = (typeof PREVIEW_REFUSALS)[number];

const openPreviewSchema = z.object({ openedAt: z.string(), closesAt: z.string(), people: z.number().int().nonnegative() });

export const runPreviewSchema = z.object({
  runId: z.string(),
  onMyDevice: z.boolean(),
  refusal: z.enum(PREVIEW_REFUSALS).nullable(),
  open: openPreviewSchema.nullable(),
});
export type RunPreview = z.infer<typeof runPreviewSchema>;

export const runPreviewResponseSchema = z.object({ preview: runPreviewSchema.nullable() });
export type RunPreviewResponse = z.infer<typeof runPreviewResponseSchema>;

export const runPreviewsResponseSchema = z.object({ previews: z.array(runPreviewSchema) });
export type RunPreviewsResponse = z.infer<typeof runPreviewsResponseSchema>;

export const devicePreviewSchema = openPreviewSchema.extend({ runId: z.string(), deviceId: z.string(), deviceName: z.string() });
export type DevicePreview = z.infer<typeof devicePreviewSchema>;

export const devicePreviewsResponseSchema = z.object({ previews: z.array(devicePreviewSchema) });
export type DevicePreviewsResponse = z.infer<typeof devicePreviewsResponseSchema>;

export const previewVisitResponseSchema = z.object({ url: z.string() });
export type PreviewVisitResponse = z.infer<typeof previewVisitResponseSchema>;
