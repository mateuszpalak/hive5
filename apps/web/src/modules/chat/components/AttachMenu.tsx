import { useRef, useState, type ReactNode } from 'react';
import { ClipboardPaste, FolderOpen, Image, Plus, Upload } from 'lucide-react';
import { Button, Menu, toast, type MenuItem } from '@/ui';
import { canReadClipboardImages, clipboardImages } from '../attachments/files';
import { FilePickerDialog } from '../attachments/FilePickerDialog';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/**
 * The composer's "+" (D70): a menu of the ways to attach a file that the app supports. Upload
 * (any file), Photo or video (the media picker; the photo library or camera on phones), From
 * Files (a file already shared in a conversation) and, where the browser can read it, an image
 * from the clipboard. Paste and drag & drop keep working on the field itself. `hints` (the
 * composer's keyboard help) closes the menu under a separator.
 */
export function AttachMenu({ disabled, onFiles, hints }: { disabled?: boolean; onFiles: (files: File[]) => void; hints?: ReactNode }) {
  const anyFile = useRef<HTMLInputElement>(null);
  const media = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);

  const fromClipboard = async () => {
    try {
      const files = await clipboardImages();
      if (files.length) onFiles(files);
      else toast.info(tr('composer.clipboardEmpty'), { description: tr('composer.clipboardEmptyHint') });
    } catch (err) {
      toast.error(tr('composer.clipboardFailed'), { description: (err as Error).message });
    }
  };

  const items: MenuItem[] = [
    { label: tr('composer.attachUpload'), icon: <Upload />, onSelect: () => anyFile.current?.click() },
    { label: tr('composer.attachMedia'), icon: <Image />, onSelect: () => media.current?.click() },
    { label: tr('composer.attachFromFiles'), icon: <FolderOpen />, onSelect: () => setPicking(true) },
    ...(canReadClipboardImages() ? [{ label: tr('composer.attachClipboard'), icon: <ClipboardPaste />, onSelect: () => void fromClipboard() }] : []),
    ...(hints ? ([{ type: 'separator' }, { type: 'label', label: tr('composer.hintsTitle') }, { type: 'label', label: hints }] satisfies MenuItem[]) : []),
  ];

  const input = (ref: typeof anyFile, testId: string, accept?: string) => (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      tabIndex={-1}
      aria-hidden
      {...(accept ? { accept } : {})}
      data-testid={testId}
      onChange={(e) => {
        onFiles(Array.from(e.target.files ?? []));
        e.target.value = '';
      }}
    />
  );

  return (
    <>
      <Menu
        items={items}
        className="min-w-52"
        trigger={({ ref, ...props }) => (
          <Button
            ref={ref}
            {...props}
            variant="ghost"
            size="icon"
            aria-label={tr('composer.attach')}
            title={tr('composer.attachTitle')}
            disabled={disabled}
            data-testid="composer-plus"
            className="shrink-0 rounded-full text-muted aria-expanded:bg-selected aria-expanded:text-fg"
          >
            <Plus className="size-4.5" strokeWidth={2} />
          </Button>
        )}
      />
      {input(anyFile, 'composer-file-input')}
      {input(media, 'composer-media-input', 'image/*,video/*')}
      <FilePickerDialog open={picking} onClose={() => setPicking(false)} onPick={(file) => onFiles([file])} />
    </>
  );
}
