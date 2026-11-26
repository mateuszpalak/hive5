import { File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo } from 'lucide-react';
import { cn } from '@/ui';
import { fileKind } from './files';

const ICONS = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FileText,
  text: FileCode,
  archive: FileArchive,
  sheet: FileSpreadsheet,
  doc: FileText,
  other: File,
} as const;

const TONES: Record<keyof typeof ICONS, string> = {
  image: 'bg-info-soft text-info',
  video: 'bg-info-soft text-info',
  audio: 'bg-info-soft text-info',
  pdf: 'bg-danger-soft text-danger',
  text: 'bg-surface-3 text-fg',
  archive: 'bg-surface-3 text-muted',
  sheet: 'bg-accent-soft text-success',
  doc: 'bg-info-soft text-info',
  other: 'bg-surface-3 text-muted',
};

export function FileIcon({ mimeType, name, className }: { mimeType: string; name?: string; className?: string }) {
  const kind = fileKind(mimeType, name);
  const Icon = ICONS[kind];
  return (
    <span className={cn('grid size-10 shrink-0 place-items-center rounded-lg', TONES[kind], className)} aria-hidden>
      <Icon className="size-5" />
    </span>
  );
}
