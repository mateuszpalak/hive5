import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_EVIDENCE_EN = {
  evidenceNotUsed: 'This workflow does not collect evidence for acceptance criteria',
  evidenceNeedsProof: 'Say what you checked, or add a link or a file',
  evidenceChanged: 'The criteria or the result changed in the meantime; check them again',
  evidenceTooManyFiles: 'A run can hold up to {max} evidence files',
  evidenceFileType: 'Evidence can be an image (PNG, JPEG, GIF, WebP), a recording (MP4, WebM), a PDF or a plain text file',
  evidenceFileEmpty: 'The file is empty',
  commandChecksUnavailable: 'The commands cannot run now. Reload the page to see why.',
  commandChecksOwnerOnly: 'Only the owner of the device can run these commands on it',
  commandChecksRunning: 'The commands are already running',
} as const satisfies ServerMessageCatalog;
