import { z } from 'zod';

export const DEVICE_METRICS_REPORT_SECONDS = 15;

const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const deviceMetricsSchema = z.object({
  cpuPercent: z.number().min(0).max(100),
  cpuCount: z.number().int().min(1).max(4096),
  memoryUsed: bytes,
  memoryTotal: bytes,
  diskUsed: bytes.optional(),
  diskTotal: bytes.optional(),
});
export type DeviceMetrics = z.infer<typeof deviceMetricsSchema>;

export const deviceLoadSchema = z.object({
  deviceId: z.string(),
  name: z.string(),
  os: z.string(),
  reportsMetrics: z.boolean(),
  metrics: deviceMetricsSchema.nullable(),
  measuredAt: z.string().nullable(),
});
export type DeviceLoad = z.infer<typeof deviceLoadSchema>;

export const deviceLoadResponseSchema = z.object({ machines: z.array(deviceLoadSchema) });
export type DeviceLoadResponse = z.infer<typeof deviceLoadResponseSchema>;
