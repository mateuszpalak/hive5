import { useState } from 'react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { cn } from './cn';
import { StatusDot } from './Badge';
import { isImageAvatar, resolveAgentAvatar } from './mascots';

type Size = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
const sizes: Record<Size, string> = { xs: 'size-5 text-[11px]', sm: 'size-7 text-xs', md: 'size-9 text-sm', lg: 'size-12 text-base', xl: 'size-16 text-xl' };
const EMOJI: Record<Size, string> = { xs: 'text-[11px]', sm: 'text-[15px]', md: 'text-lg', lg: 'text-2xl', xl: 'text-[2rem]' };
/** the role emoji riding along with the placeholder bee („prop” badge) */
const PROP: Record<Size, string | null> = { xs: null, sm: null, md: 'size-[18px] text-[11px]', lg: 'size-6 text-[13px]', xl: 'size-7 text-base' };
/** brand-harmonious tones defined in styles.css (.avatar-tone-N sets --av-bg/--av-fg for light and dark) */
const TONES = 8;

/** Soft felt tile behind agent avatars: warm honey gradient, a faint inner stitch from md up. */
const PLUSH =
  'rounded-[32%] bg-[radial-gradient(120%_120%_at_30%_15%,#fffaf0_0%,#fdeccb_55%,#f8d99a_100%)] shadow-[inset_0_-2px_4px_rgb(146_64_14/0.14),inset_0_1px_0_rgb(255_255_255/0.8),0_1px_2px_rgb(120_53_15/0.14)] ring-1 ring-amber-900/10 ring-inset dark:bg-[radial-gradient(120%_120%_at_30%_15%,#54401c_0%,#3a2b12_60%,#2a1f0d_100%)] dark:shadow-[inset_0_-2px_4px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.08)] dark:ring-amber-200/10';
const STITCH = 'after:pointer-events-none after:absolute after:inset-[3px] after:rounded-[inherit] after:border after:border-dashed after:border-amber-800/20 dark:after:border-amber-200/15';

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0]![0] ?? '') + (parts.length > 1 ? (parts.at(-1)![0] ?? '') : '')).toUpperCase();
}

/** what fits legibly in the tile: one letter at xs (20 px tile, 11 px type), two from sm up */
function monogram(name: string, size: Size): string {
  const v = initials(name);
  return size === 'xs' ? v.slice(0, 1) : v;
}

export function avatarTone(seed: string): number {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % TONES;
}

function colorFor(seed: string): string {
  return `avatar-tone-${avatarTone(seed)} bg-(--av-bg) text-(--av-fg) ring-1 ring-inset ring-black/5 dark:ring-white/5`;
}

export interface AvatarProps {
  name: string;
  /** user: photo URL; agent: emoji or image URL */
  src?: string | null;
  /** agent slug — lets catalog agents resolve to their plush mascot */
  slug?: string | null;
  size?: Size;
  /** agents get a plush rounded-square tile */
  kind?: 'user' | 'agent';
  status?: AgentStatus | PresenceStatus;
  className?: string;
}

export function Avatar({ name, src, slug, size = 'md', kind = 'user', status, className }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const dot = status && <StatusDot status={status} className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-surface" />;

  if (kind === 'agent') {
    const r = resolveAgentAvatar(src, slug);
    const image = r.image && r.image !== broken ? r.image : null;
    const emoji = r.emoji;
    const mascot = !!image && image.startsWith('/mascots/');
    const prop = image && emoji ? PROP[size] : null;
    return (
      <span className={cn('relative inline-flex shrink-0', className)} {...(name ? { role: 'img', 'aria-label': name } : { 'aria-hidden': true })}>
        <span className={cn(sizes[size], 'relative inline-flex items-center justify-center overflow-hidden', image || emoji ? PLUSH : cn('rounded-[32%] font-semibold', colorFor(name)), (size === 'lg' || size === 'xl') && (image || emoji) && STITCH)}>
          {image ? (
            <img
              src={image}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setBroken(image)}
              className={cn('size-full', mascot ? 'translate-y-[3%] scale-[1.05] object-contain drop-shadow-[0_1px_1.5px_rgb(120_53_15/0.35)]' : 'object-cover')}
            />
          ) : emoji ? (
            <span className={cn('leading-none drop-shadow-[0_1px_0_rgb(255_255_255/0.6)] select-none dark:drop-shadow-none', EMOJI[size])}>{emoji}</span>
          ) : (
            monogram(name, size)
          )}
        </span>
        {prop && (
          <span aria-hidden className={cn('absolute -bottom-1 -left-1 grid place-items-center rounded-full bg-surface leading-none shadow-sm ring-1 ring-amber-900/15 dark:ring-amber-200/15', prop)}>
            {emoji}
          </span>
        )}
        {dot}
      </span>
    );
  }

  const isEmoji = src && !isImageAvatar(src);
  const shape = 'rounded-full';
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      {src && !isEmoji && src !== broken ? (
        <img src={src} alt={name} referrerPolicy="no-referrer" onError={() => setBroken(src)} className={cn(sizes[size], shape, 'object-cover')} />
      ) : (
        <span className={cn(sizes[size], shape, 'inline-flex items-center justify-center font-semibold tracking-tight select-none', isEmoji ? 'bg-surface-3' : colorFor(name))} role="img" aria-label={name} title={size === 'xs' ? name : undefined}>
          {isEmoji ? src : monogram(name, size)}
        </span>
      )}
      {dot}
    </span>
  );
}
