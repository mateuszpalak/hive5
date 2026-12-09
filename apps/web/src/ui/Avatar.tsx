import { useState, type CSSProperties } from 'react';
import { Hand } from 'lucide-react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { cn } from './cn';
import { uiMessages } from './messages';
import { StatusDot } from './Badge';
import { isImageAvatar, mascotRig, resolveAgentAvatar, type AgentMood, type MascotRig } from './mascots';
import './mascot-mood.css';

/** `tile`: 56 px, the pinned agent tiles of the chat sidebar (D71) */
export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'tile' | 'xl';
type Size = AvatarSize;
const sizes: Record<Size, string> = { xs: 'size-5 text-[11px]', sm: 'size-7 text-xs', md: 'size-9 text-sm', lg: 'size-12 text-base', tile: 'size-14 text-lg', xl: 'size-16 text-xl' };
/** the box of each size (for faces drawn next to an avatar, e.g. the "+N" of a stack) */
export const AVATAR_BOX: Readonly<Record<Size, string>> = sizes;
const EMOJI: Record<Size, string> = { xs: 'text-[11px]', sm: 'text-[15px]', md: 'text-lg', lg: 'text-2xl', tile: 'text-[1.75rem]', xl: 'text-[2rem]' };
/** the role emoji riding along with the placeholder bee ("prop" badge) */
const PROP: Record<Size, string | null> = { xs: null, sm: null, md: 'size-[18px] text-[11px]', lg: 'size-6 text-[13px]', tile: 'size-6 text-sm', xl: 'size-7 text-base' };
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
  /** agent slug; lets catalog agents resolve to their plush mascot */
  slug?: string | null;
  size?: Size;
  /** agents get a plush rounded-square tile */
  kind?: 'user' | 'agent';
  status?: AgentStatus | PresenceStatus;
  /**
   * W2: the living mascot. Pass it only for the avatar in focus (page header, run page, profile card),
   * never in lists; it animates from md up and stays still under reduced motion.
   */
  mood?: AgentMood;
  className?: string;
}

/** a mood animates only where the bee is big enough to read it */
const LIVE_SIZES: ReadonlySet<Size> = new Set(['md', 'lg', 'tile', 'xl']);

const MOOD_LABEL: Readonly<Record<AgentMood, string>> = lazyRecord(['idle', 'thinking', 'working', 'typing', 'waiting', 'done'], (m) => uiMessages.t(`mood.${m}`));

/** an organza wing like the art's own (translucent, soft seam), drawn once and fluttered behind the body */
function Wing({ rig }: { rig: MascotRig }) {
  const [x, y] = rig.wing;
  return (
    <svg aria-hidden viewBox="0 0 40 40" className="mascot-wing" style={{ left: `${x - 17}%`, top: `${y - 17}%` }}>
      <path d="M34 34C22 33 6 24 5 13 4.5 7 10 4.5 16 7c9 4 16 15 18 27Z" fill="rgb(255 255 255 / 0.62)" stroke="rgb(150 170 190 / 0.55)" strokeWidth="1.2" />
      <path d="M34 34C27 26 16 18 10 13" fill="none" stroke="rgb(150 170 190 / 0.4)" strokeWidth="0.9" strokeDasharray="2 2" />
    </svg>
  );
}

function Lids({ rig }: { rig: MascotRig }) {
  return rig.eyes.map(([cx, cy, rx, ry], i) => <span key={i} aria-hidden className="mascot-lid" style={{ left: `${cx - rx}%`, top: `${cy - ry}%`, width: `${rx * 2}%`, height: `${ry * 2}%` }} />);
}

export function Avatar({ name, src, slug, size = 'md', kind = 'user', status, mood, className }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const dot = status && <StatusDot status={status} className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-surface" />;

  if (kind === 'agent') {
    const r = resolveAgentAvatar(src, slug, slug || name);
    const image = r.image && r.image !== broken ? r.image : null;
    const emoji = r.emoji;
    const mascot = !!image && image.startsWith('/mascots/');
    const prop = image && emoji ? PROP[size] : null;
    const live = mood && LIVE_SIZES.has(size) ? mood : null;
    const rig = live && mascot ? mascotRig(image) : null;
    const face = image ? (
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
    );
    const label = name ? (live ? `${name} (${MOOD_LABEL[live]})` : name) : '';
    return (
      <span
        className={cn('relative inline-flex shrink-0', className)}
        {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
        {...(live ? { 'data-mood': live, style: { '--mascot-phase': `-${(avatarTone(name) * 0.7).toFixed(1)}s` } as CSSProperties } : {})}
      >
        <span
          className={cn(
            sizes[size],
            'relative inline-flex items-center justify-center overflow-hidden',
            image || emoji ? PLUSH : cn('rounded-[32%] font-semibold', colorFor(name)),
            (size === 'lg' || size === 'tile' || size === 'xl') && (image || emoji) && STITCH,
          )}
        >
          {live ? (
            <span className="mascot-pose absolute inset-0 grid place-items-center">
              {rig && <Wing rig={rig} />}
              {rig ? (
                <span className="absolute inset-0 translate-y-[3%] scale-[1.05]">
                  <img src={image!} alt="" draggable={false} onError={() => setBroken(image)} className="size-full object-contain drop-shadow-[0_1px_1.5px_rgb(120_53_15/0.35)]" />
                  <Lids rig={rig} />
                </span>
              ) : (
                face
              )}
            </span>
          ) : (
            face
          )}
        </span>
        {live === 'waiting' && (
          <span
            aria-hidden
            className="mascot-cue absolute -top-1 -right-1 grid size-[38%] min-w-4 place-items-center rounded-full bg-waiting-soft text-waiting-ink shadow-sm ring-1 ring-status-blocked/50"
          >
            <Hand className="size-[62%]" strokeWidth={2.25} />
          </span>
        )}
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
        <span
          className={cn(sizes[size], shape, 'inline-flex items-center justify-center font-semibold tracking-tight select-none', isEmoji ? 'bg-surface-3' : colorFor(name))}
          role="img"
          aria-label={name}
          title={size === 'xs' ? name : undefined}
        >
          {isEmoji ? src : monogram(name, size)}
        </span>
      )}
      {dot}
    </span>
  );
}
