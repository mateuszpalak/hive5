import { useState, type CSSProperties, type ReactNode } from 'react';
import { Hand } from 'lucide-react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { cn } from './cn';
import { uiMessages } from './messages';
import { StatusDot } from './Badge';
import { isImageAvatar, mascotRig, resolveAgentAvatar, type AgentMood, type MascotRig } from './mascots';
import './mascot-mood.css';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'tile' | 'xl';
type Size = AvatarSize;
const sizes: Record<Size, string> = {
  xs: 'size-5 text-[10px]',
  sm: 'size-[26px] text-xs',
  md: 'size-8 text-[13px]',
  lg: 'size-10 text-sm',
  tile: 'size-16 text-xl',
  xl: 'size-16 text-xl',
};
export const AVATAR_BOX: Readonly<Record<Size, string>> = sizes;
export const AGENT_RADIUS: Readonly<Record<Size, string>> = {
  xs: 'rounded-[6px]',
  sm: 'rounded-[7px]',
  md: 'rounded-[8px]',
  lg: 'rounded-[10px]',
  tile: 'rounded-[16px]',
  xl: 'rounded-[16px]',
};
const GLYPH: Record<Size, string> = { xs: 'size-3.5', sm: 'size-[18px]', md: 'size-[22px]', lg: 'size-7', tile: 'size-[46px]', xl: 'size-[46px]' };
const EMOJI: Record<Size, string> = { xs: 'text-[11px]', sm: 'text-sm', md: 'text-base', lg: 'text-xl', tile: 'text-[2rem]', xl: 'text-[2rem]' };
const PLUSH_EMOJI: Record<Size, string> = { xs: 'text-[11px]', sm: 'text-[15px]', md: 'text-lg', lg: 'text-2xl', tile: 'text-[1.75rem]', xl: 'text-[2rem]' };
const PROP: Record<Size, string | null> = { xs: null, sm: null, md: 'size-[18px] text-[11px]', lg: 'size-6 text-[13px]', tile: 'size-6 text-sm', xl: 'size-7 text-base' };
const DOT: Record<Size, string> = { xs: 'size-1.5', sm: 'size-2', md: 'size-2', lg: 'size-2.5', tile: 'size-3', xl: 'size-3' };

export const BEE_HUES = ['#f5a524', '#e8862a', '#f0c94a', '#d9a23a', '#c97a1e'] as const;

const PLUSH =
  'rounded-[32%] bg-[radial-gradient(120%_120%_at_30%_15%,#fffaf0_0%,#fdeccb_55%,#f8d99a_100%)] shadow-[inset_0_-2px_4px_rgb(146_64_14/0.14),inset_0_1px_0_rgb(255_255_255/0.8),0_1px_2px_rgb(120_53_15/0.14)] ring-1 ring-amber-900/10 ring-inset dark:bg-[radial-gradient(120%_120%_at_30%_15%,#54401c_0%,#3a2b12_60%,#2a1f0d_100%)] dark:shadow-[inset_0_-2px_4px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.08)] dark:ring-amber-200/10';
const STITCH = 'after:pointer-events-none after:absolute after:inset-[3px] after:rounded-[inherit] after:border after:border-dashed after:border-amber-800/20 dark:after:border-amber-200/15';

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0]![0] ?? '') + (parts.length > 1 ? (parts.at(-1)![0] ?? '') : '')).toUpperCase();
}

function monogram(name: string, size: Size): string {
  const v = initials(name);
  return size === 'xs' ? v.slice(0, 1) : v;
}

function hash(seed: string): number {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

export function avatarTone(seed: string): number {
  return hash(seed) % 8;
}

export function beeHue(seed: string): string {
  return BEE_HUES[hash(seed) % BEE_HUES.length]!;
}

export function BeeMark({ hue, className }: { hue: string; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={className} data-agent-bee>
      <ellipse className="bee-wing" cx="5.5" cy="5" rx="2.3" ry="3" fill="var(--color-ink)" fillOpacity=".35" transform="rotate(-25 5.5 5)" />
      <ellipse className="bee-wing" cx="10.5" cy="5" rx="2.3" ry="3" fill="var(--color-ink)" fillOpacity=".35" transform="rotate(25 10.5 5)" />
      <circle cx="8" cy="9.5" r="5" fill={hue} />
      <path d="M4 9h8M4.4 11.6h7.2" stroke="var(--color-on-honey)" strokeWidth="1.3" />
    </svg>
  );
}

export interface AvatarProps {
  name: string;
  src?: string | null;
  slug?: string | null;
  size?: Size;
  kind?: 'user' | 'agent';
  status?: AgentStatus | PresenceStatus;
  mood?: AgentMood;
  plush?: boolean;
  className?: string;
}

const LIVE_SIZES: ReadonlySet<Size> = new Set(['sm', 'md', 'lg', 'tile', 'xl']);

const MOOD_LABEL: Readonly<Record<AgentMood, string>> = lazyRecord(['idle', 'thinking', 'working', 'typing', 'waiting', 'done'], (m) => uiMessages.t(`mood.${m}`));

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

function WaitingCue() {
  return (
    <span aria-hidden className="mascot-cue absolute -top-1 -right-1 grid size-[38%] min-w-4 place-items-center rounded-full bg-waiting text-on-waiting shadow-float ring-1 ring-honey/50">
      <Hand className="size-[62%]" strokeWidth={2.25} />
    </span>
  );
}

interface AgentFrameProps {
  name: string;
  live: AgentMood | null;
  dot: ReactNode;
  className?: string | undefined;
  children: ReactNode;
}

function AgentFrame({ name, live, dot, className, children }: AgentFrameProps) {
  const label = name ? (live ? `${name} (${MOOD_LABEL[live]})` : name) : '';
  return (
    <span
      className={cn('relative inline-flex shrink-0', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      {...(live ? { 'data-mood': live, style: { '--mascot-phase': `-${(avatarTone(name) * 0.7).toFixed(1)}s` } as CSSProperties } : {})}
    >
      {children}
      {live === 'waiting' && <WaitingCue />}
      {dot}
    </span>
  );
}

interface FaceProps {
  name: string;
  src: string | null | undefined;
  slug: string | null | undefined;
  size: Size;
  live: AgentMood | null;
  broken: string | null;
  onBroken: (src: string) => void;
}

function PlushAgent({ name, src, slug, size, live, broken, onBroken }: FaceProps) {
  const r = resolveAgentAvatar(src, slug, slug || name);
  const image = r.image && r.image !== broken ? r.image : null;
  const emoji = r.emoji;
  const mascot = !!image && image.startsWith('/mascots/');
  const prop = image && emoji ? PROP[size] : null;
  const rig = live && mascot ? mascotRig(image) : null;
  const face = image ? (
    <img
      src={image}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => onBroken(image)}
      className={cn('size-full', mascot ? 'translate-y-[3%] scale-[1.05] object-contain drop-shadow-[0_1px_1.5px_rgb(120_53_15/0.35)]' : 'object-cover')}
    />
  ) : emoji ? (
    <span className={cn('leading-none select-none', PLUSH_EMOJI[size])}>{emoji}</span>
  ) : (
    monogram(name, size)
  );
  return (
    <>
      <span className={cn(sizes[size], 'relative inline-flex items-center justify-center overflow-hidden font-semibold', PLUSH, (size === 'lg' || size === 'tile' || size === 'xl') && STITCH)}>
        {live ? (
          <span className="mascot-pose absolute inset-0 grid place-items-center">
            {rig && <Wing rig={rig} />}
            {rig ? (
              <span className="absolute inset-0 translate-y-[3%] scale-[1.05]">
                <img src={image!} alt="" draggable={false} onError={() => onBroken(image!)} className="size-full object-contain drop-shadow-[0_1px_1.5px_rgb(120_53_15/0.35)]" />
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
      {prop && (
        <span aria-hidden className={cn('absolute -bottom-1 -left-1 grid place-items-center rounded-full bg-surface leading-none shadow-sm ring-1 ring-amber-900/15 dark:ring-amber-200/15', prop)}>
          {emoji}
        </span>
      )}
    </>
  );
}

function customFace(src: string | null | undefined, slug: string | null | undefined): { image: string | null; emoji: string | null } {
  const r = resolveAgentAvatar(src, slug, null);
  if (r.image && !r.image.startsWith('/mascots/')) return { image: r.image, emoji: null };
  if (r.emoji && !r.mascot) return { image: null, emoji: r.emoji };
  return { image: null, emoji: null };
}

function BeeAgent({ name, src, slug, size, live, broken, onBroken }: FaceProps) {
  const custom = customFace(src, slug);
  const image = custom.image && custom.image !== broken ? custom.image : null;
  const face = image ? (
    <img src={image} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken(image)} className="size-full object-cover" />
  ) : custom.emoji ? (
    <span className={cn('leading-none select-none', EMOJI[size])}>{custom.emoji}</span>
  ) : (
    <BeeMark hue={beeHue(slug || name)} className={GLYPH[size]} />
  );
  return (
    <span data-agent-tile className={cn(sizes[size], AGENT_RADIUS[size], 'relative inline-flex items-center justify-center overflow-hidden bg-honey-tint')}>
      {live ? <span className="mascot-pose absolute inset-0 grid place-items-center">{face}</span> : face}
    </span>
  );
}

export function Avatar({ name, src, slug, size = 'md', kind = 'user', status, mood, plush = false, className }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const dot = status && <StatusDot status={status} className={cn('absolute -right-0.5 -bottom-0.5 ring-2 ring-bg', DOT[size])} />;

  if (kind === 'agent') {
    const live = mood && LIVE_SIZES.has(size) ? mood : null;
    const Face = plush ? PlushAgent : BeeAgent;
    return (
      <AgentFrame name={name} live={live} dot={dot} className={className}>
        <Face name={name} src={src} slug={slug} size={size} live={live} broken={broken} onBroken={setBroken} />
      </AgentFrame>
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
          className={cn(sizes[size], shape, 'inline-flex items-center justify-center bg-raised font-semibold tracking-tight text-ink select-none')}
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
