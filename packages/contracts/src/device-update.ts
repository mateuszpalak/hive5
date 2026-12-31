import { z } from 'zod';

export const DEVICE_UPDATE_STATES = ['idle', 'waiting', 'updating', 'failed'] as const;
export type DeviceUpdateState = (typeof DEVICE_UPDATE_STATES)[number];

export const deviceUpdateReportSchema = z.object({
  state: z.enum(DEVICE_UPDATE_STATES),
  release: z.string().max(100).nullable().default(null),
  error: z.string().max(40).nullable().default(null),
});
export type DeviceUpdateReport = z.infer<typeof deviceUpdateReportSchema>;

export interface DeviceUpdate extends DeviceUpdateReport {
  newVersion: string | null;
  supported: boolean | null;
  automatic: boolean;
}

export const requestDeviceUpdateBodySchema = z.object({ cancel: z.boolean().default(false) });
