import type { RunnerClientMessage } from '@hive/contracts';

export const DEVICE_OUTDATED = 'The Hive5 app on this device is too old for this server; update the Hive5 app';

export function rejectionMessage(code: Extract<RunnerClientMessage, { t: 'run.rejected' }>['code'], message: string): string {
  switch (code) {
    case 'no_project_mapping':
      return message || 'The device has no local path for this project; set it in the Hive5 app (Settings → Devices → Projects).';
    case 'busy':
      return `The device is busy with other runs${message ? `: ${message}` : ''}; try later or move the run to the server.`;
    case 'unsupported':
      return message || 'The device does not support this run (e.g. a provider other than Claude).';
    case 'duplicate':
      return message || 'The device already ran this run.';
    case 'invalid_job':
      return message || 'The device refused the job as invalid.';
    default:
      return message || 'The device could not start the run.';
  }
}
