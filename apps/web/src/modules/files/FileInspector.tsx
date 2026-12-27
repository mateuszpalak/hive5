import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Download, ExternalLink, MessageSquare, X } from 'lucide-react';
import { useAttachmentSrc } from '@/shell';
import { Button, Spinner } from '@/ui';
import { download, openOriginal } from './actions';
import { ExtChip, KindIcon } from './FileParts';
import { formatBytes, isImage, messageSearch, placeLabel, postedLabel } from './format';
import { filesMessages } from './messages';
import type { FileItem } from './types';

const LINK_BUTTON =
  'inline-flex h-control-md min-w-0 items-center justify-center gap-1.5 rounded-sm border border-line-strong px-2.5 text-small font-medium text-ink transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none';

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5 text-sm">
      <dt className="w-20 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function PreviewBox({ item, onPreview }: { item: FileItem; onPreview: () => void }) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  const image = isImage(a);
  const { src } = useAttachmentSrc(image ? a.url : null);
  if (!image) {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-3 rounded-md border border-line bg-bg">
        <KindIcon a={a} className="size-8 text-subtle" />
        <ExtChip a={a} />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onPreview}
      aria-label={t('preview', { name: a.name })}
      className="grid h-56 w-full place-items-center overflow-hidden rounded-md border border-line bg-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {src ? <img src={src} alt={a.name} className="max-h-full max-w-full object-contain" /> : <Spinner />}
    </button>
  );
}

export function FileDetails({ item, author, onPreview }: { item: FileItem; author: string; onPreview: () => void }) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  return (
    <div className="space-y-4">
      <PreviewBox item={item} onPreview={onPreview} />
      <dl className="space-y-2">
        <Meta label={t('meta.from')}>{t('authorIn', { author, place: placeLabel(item) })}</Meta>
        <Meta label={t('meta.sent')}>{postedLabel(item.postedAt)}</Meta>
        <Meta label={t('meta.size')}>{formatBytes(a.size)}</Meta>
        {a.width && a.height ? (
          <Meta label={t('meta.dimensions')}>
            <span className="font-mono text-xs">
              {a.width}×{a.height}
            </span>
          </Meta>
        ) : null}
        <Meta label={t('meta.type')}>
          <span className="font-mono text-xs">{a.mimeType}</span>
        </Meta>
      </dl>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
        <Button icon={<Download className="size-3.5" />} onClick={() => void download(a)}>
          {t('download')}
        </Button>
        <Link to="/chat/$channelId" params={{ channelId: item.channel.id }} search={messageSearch(item) as never} className={LINK_BUTTON}>
          <MessageSquare className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{t('showInConversation')}</span>
        </Link>
      </div>
      <Button variant="ghost" size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => void openOriginal(a)}>
        {t('openOriginal')}
      </Button>
    </div>
  );
}

export function FileInspector({ item, author, onClose, onPreview }: { item: FileItem; author: string; onClose: () => void; onPreview: () => void }) {
  const { t } = filesMessages.useT();
  return (
    <aside aria-label={t('details')} className="flex h-full w-[360px] shrink-0 flex-col border-l border-line bg-panel">
      <div className="flex h-topbar shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
        <span className="min-w-0 flex-1 truncate font-medium" title={item.attachment.name}>
          {item.attachment.name}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label={t('close')} onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
        <FileDetails item={item} author={author} onPreview={onPreview} />
      </div>
    </aside>
  );
}
