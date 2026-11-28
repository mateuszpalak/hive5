import { useId, type ReactNode } from 'react';
import { MessageCircle, Rows3, Rows4, StretchHorizontal } from 'lucide-react';
import {
  CHAT_DENSITIES,
  CHAT_DENSITY_LABELS,
  CHAT_LAYOUT_LABELS,
  CHAT_LAYOUTS,
  CHAT_TEXT_SIZE_LABELS,
  CHAT_TEXT_SIZE_NAMES,
  CHAT_TEXT_SIZES,
  CHAT_WALLPAPER_LABELS,
  CHAT_WALLPAPERS,
  type ChatAppearance,
  type ChatTextSize,
  type ChatWallpaper,
} from '@hive/contracts';
import { cn } from '@/ui';
import { chatFrameProps } from './appearance';

interface Option<T extends string> {
  value: T;
  label: ReactNode;
  /** spoken name when the visible label is not enough (S / M / L) */
  name?: string;
}

/**
 * One choice as a row of segments. Native radios underneath, so arrow keys move the choice and the
 * group reads as one question to a screen reader.
 */
function Segmented<T extends string>({ legend, value, options, onChange }: { legend: string; value: T; options: Option<T>[]; onChange: (v: T) => void }) {
  const name = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${name}-label`} className="text-sm font-medium text-fg">
        {legend}
      </span>
      <div role="radiogroup" aria-labelledby={`${name}-label`} className="flex w-full rounded-lg border border-border bg-surface-2 p-0.5">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <label
              key={o.value}
              className={cn(
                'relative inline-flex h-control-sm min-w-0 flex-auto cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap transition-colors [&_svg]:size-4 [&_svg]:shrink-0',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-ring',
                on ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
              )}
            >
              <input type="radio" name={name} value={o.value} checked={on} onChange={() => onChange(o.value)} className="sr-only" {...(o.name ? { 'aria-label': o.name } : {})} />
              {o.label}
            </label>
          );
        })}
      </div>
    </div>
  );
}

const TEXT_GLYPH: Record<ChatTextSize, string> = { s: 'text-xs', m: 'text-sm', l: 'text-base' };

/** a thumbnail of the wallpaper itself, drawn by the same CSS as the chat */
function WallpaperSwatch({ wallpaper }: { wallpaper: ChatWallpaper }) {
  const frame = chatFrameProps({ layout: 'flat', textSize: 'm', density: 'comfortable', wallpaper });
  return <span aria-hidden {...frame} className={cn(frame.className, 'chat-wall-swatch size-5 shrink-0 rounded-md border border-border', wallpaper === 'none' && 'bg-surface')} />;
}

/** The four chat-look choices; every change is saved and applied at once. */
export function AppearanceControls({ value, onChange }: { value: ChatAppearance; onChange: (patch: Partial<ChatAppearance>) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        legend="Układ"
        value={value.layout}
        onChange={(layout) => onChange({ layout })}
        options={CHAT_LAYOUTS.map((v) => ({
          value: v,
          label: (
            <>
              {v === 'flat' ? <StretchHorizontal aria-hidden /> : <MessageCircle aria-hidden />}
              {CHAT_LAYOUT_LABELS[v]}
            </>
          ),
        }))}
      />
      <Segmented
        legend="Rozmiar tekstu"
        value={value.textSize}
        onChange={(textSize) => onChange({ textSize })}
        options={CHAT_TEXT_SIZES.map((v) => ({
          value: v,
          name: CHAT_TEXT_SIZE_NAMES[v],
          label: <span className={cn('w-4 text-center leading-none font-semibold', TEXT_GLYPH[v])}>{CHAT_TEXT_SIZE_LABELS[v]}</span>,
        }))}
      />
      <Segmented
        legend="Gęstość"
        value={value.density}
        onChange={(density) => onChange({ density })}
        options={CHAT_DENSITIES.map((v) => ({
          value: v,
          label: (
            <>
              {v === 'comfortable' ? <Rows3 aria-hidden /> : <Rows4 aria-hidden />}
              {CHAT_DENSITY_LABELS[v]}
            </>
          ),
        }))}
      />
      <Segmented
        legend="Tapeta"
        value={value.wallpaper}
        onChange={(wallpaper) => onChange({ wallpaper })}
        options={CHAT_WALLPAPERS.map((v) => ({
          value: v,
          label: (
            <>
              <WallpaperSwatch wallpaper={v} />
              {CHAT_WALLPAPER_LABELS[v]}
            </>
          ),
        }))}
      />
    </div>
  );
}
