import { useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { BEE_HUES, BeeMark, beeAvatar, beeHue, Button, chosenBeeHue, cn, isImageAvatar, toast } from '@/ui';
import { AgentAvatar } from './components';
import { avatarMessages } from './avatar.messages';

const { t } = avatarMessages;

export const AVATAR_MAX_LENGTH = 16_000;
const AVATAR_PIXELS = 96;
const QUALITIES = [0.85, 0.7, 0.5];
const HUE_NAMES = ['hue.0', 'hue.1', 'hue.2', 'hue.3', 'hue.4'] as const;
const hueName = (i: number) => t(HUE_NAMES[i] ?? 'hue.0');

export class AvatarImageError extends Error {}

export function pickAvatarEncoding(encode: (type: string, quality: number) => string): string {
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const quality of QUALITIES) {
      const url = encode(type, quality);
      if (url.startsWith(`data:${type};base64,`) && url.length <= AVATAR_MAX_LENGTH) return url;
    }
  }
  throw new AvatarImageError(t('tooLarge'));
}

export async function imageToAvatar(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new AvatarImageError(t('notImage'));
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_PIXELS;
  canvas.height = AVATAR_PIXELS;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new AvatarImageError(t('failed'));
  const side = Math.min(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
  bitmap.close();
  return pickAvatarEncoding((type, quality) => canvas.toDataURL(type, quality));
}

export interface AvatarPickerProps {
  value: string;
  onChange: (avatar: string) => void;
  name: string;
  seed: string;
  size?: 'lg' | 'xl';
}

export function AvatarPicker({ value, onChange, name, seed, size = 'xl' }: AvatarPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const uploaded = isImageAvatar(value) && !value.startsWith('/mascots/');
  const seedHue = BEE_HUES.indexOf(beeHue(seed) as (typeof BEE_HUES)[number]);
  const current = chosenBeeHue(value) ?? (uploaded ? -1 : seedHue);
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      onChange(await imageToAvatar(file));
    } catch (err) {
      toast.error(t('failed'), { description: err instanceof AvatarImageError ? err.message : undefined });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <fieldset className="flex min-w-0 items-start gap-4">
      <legend className="sr-only">{t('legend')}</legend>
      <AgentAvatar agent={{ name, avatar: value || null, status: 'idle', slug: seed }} size={size} />
      <div className="min-w-0 flex-1 space-y-2">
        <div role="radiogroup" aria-label={t('hues')} className="flex flex-wrap gap-1.5">
          {BEE_HUES.map((hue, i) => (
            <button
              key={hue}
              type="button"
              role="radio"
              aria-checked={current === i}
              aria-label={hueName(i)}
              title={hueName(i)}
              onClick={() => onChange(beeAvatar(i))}
              className={cn(
                'grid size-control-lg place-items-center rounded-md border border-line-strong bg-honey-tint transition-colors hover:border-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                current === i && 'border-honey shadow-ring-honey',
              )}
            >
              <BeeMark hue={hue} className="size-5" />
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" tabIndex={-1} aria-hidden onChange={(e) => void upload(e.target.files?.[0])} />
          <Button size="sm" icon={<ImagePlus className="size-3.5" />} loading={busy} onClick={() => input.current?.click()}>
            {uploaded ? t('replace') : t('upload')}
          </Button>
          {uploaded && (
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => onChange(beeAvatar(seedHue))}>
              {t('remove')}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted">{t('help')}</p>
      </div>
    </fieldset>
  );
}
