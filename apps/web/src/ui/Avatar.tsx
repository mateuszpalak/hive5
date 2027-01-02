import { useState, type CSSProperties, type ReactNode } from 'react';
import { Hand } from 'lucide-react';
import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { cn } from './cn';
import { uiMessages } from './messages';
import { StatusDot } from './Badge';
import { DEFAULT_MASCOT, isImageAvatar, resolveAgentAvatar, type AgentMood } from './mascots';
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
const DOT: Record<Size, string> = { xs: 'size-1.5', sm: 'size-2', md: 'size-2', lg: 'size-2.5', tile: 'size-3', xl: 'size-3' };

export const BEE_HUES = ['#f5a524', '#e8862a', '#f0c94a', '#d9a23a', '#c97a1e'] as const;

const TILE_SHAPE = 'rounded-[32%]';
const PLUSH =
  'bg-[radial-gradient(120%_120%_at_30%_15%,#fffaf0_0%,#fdeccb_55%,#f8d99a_100%)] shadow-[inset_0_-2px_4px_rgb(146_64_14/0.14),inset_0_1px_0_rgb(255_255_255/0.8),0_1px_2px_rgb(120_53_15/0.14)] ring-1 ring-amber-900/10 ring-inset dark:bg-[radial-gradient(120%_120%_at_30%_15%,#54401c_0%,#3a2b12_60%,#2a1f0d_100%)] dark:shadow-[inset_0_-2px_4px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.08)] dark:ring-amber-200/10';
const STITCH = 'after:pointer-events-none after:absolute after:inset-[3px] after:rounded-[inherit] after:border after:border-dashed after:border-amber-800/20 dark:after:border-amber-200/15';

const COLOURED_TILE = 'agent-tile shadow-[inset_0_-2px_4px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.08)] ring-1 ring-black/10 ring-inset dark:ring-white/10';

export const AGENT_HUES = [250, 175, 305, 215, 350, 140] as const;

function agentSeed(slug: string | null | undefined, name: string): string {
  return (slug || name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[łŁ]/g, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const CATALOG_AGENTS_SPREAD = 2378;

function evenHash(seed: string): number {
  let h = CATALOG_AGENTS_SPREAD;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

export function agentHue(slug: string | null | undefined, name = ''): number | null {
  const seed = agentSeed(slug, name);
  return seed ? AGENT_HUES[evenHash(seed) % AGENT_HUES.length]! : null;
}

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

const BEE_AVATAR = /^bee:(\d)$/;

export function beeAvatar(hueIndex: number): string {
  return `bee:${hueIndex}`;
}

export function chosenBeeHue(src: string | null | undefined): number | null {
  const m = src ? BEE_AVATAR.exec(src.trim()) : null;
  const index = m ? Number(m[1]) : -1;
  return index >= 0 && index < BEE_HUES.length ? index : null;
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
  still?: boolean;
  brand?: boolean;
  className?: string;
}

const LIVE_SIZES: ReadonlySet<Size> = new Set(['sm', 'md', 'lg', 'tile', 'xl']);

const MOOD_LABEL: Readonly<Record<AgentMood, string>> = lazyRecord(['idle', 'thinking', 'working', 'typing', 'waiting', 'done'], (m) => uiMessages.t(`mood.${m}`));

function Wings() {
  return (
    <svg aria-hidden viewBox="0 0 100 100" className="mascot-wings">
      <g className="mascot-wing mascot-wing-back">
        <ellipse cx="22" cy="30" rx="11" ry="19" transform="rotate(-48 22 30)" />
      </g>
      <g className="mascot-wing">
        <ellipse cx="32" cy="22" rx="10" ry="18" transform="rotate(-22 32 22)" />
      </g>
    </svg>
  );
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
  still: boolean;
  brand: boolean;
  broken: string | null;
  onBroken: (src: string) => void;
}

function plushImage(src: string | null | undefined, slug: string | null | undefined, name: string, broken: string | null): string {
  const resolved = resolveAgentAvatar(src, slug, slug || name || null).image;
  return resolved && resolved !== broken ? resolved : DEFAULT_MASCOT;
}

export interface PlushMascotProps {
  image: string;
  live: boolean;
  onBroken?: (src: string) => void;
  className?: string;
}

export function PlushMascot({ image, live, onBroken, className }: PlushMascotProps) {
  return (
    <span data-plush-bee className={cn('mascot-pose absolute', !live && 'mascot-rest', className)}>
      <Wings />
      <img
        src={image}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => onBroken?.(image)}
        className="relative size-full object-contain drop-shadow-[0_1px_1.5px_rgb(120_53_15/0.35)]"
      />
    </span>
  );
}

function PlushAgent({ name, src, slug, size, live, still, brand, broken, onBroken }: FaceProps) {
  const image = plushImage(src, slug, name, broken);
  const plush = image.startsWith('/mascots/');
  const hue = plush && !brand ? agentHue(slug, name) : null;
  return (
    <span
      data-agent-tile
      {...(hue === null ? {} : { style: { '--agent-hue': hue } as CSSProperties })}
      className={cn(
        sizes[size],
        'relative inline-flex items-center justify-center overflow-hidden',
        TILE_SHAPE,
        hue === null ? PLUSH : COLOURED_TILE,
        hue === null && (size === 'lg' || size === 'tile' || size === 'xl') && STITCH,
      )}
    >
      {plush ? (
        <PlushMascot image={image} live={!!live} onBroken={onBroken} className={cn('inset-[4%] translate-y-[3%]', (still || size === 'xs') && 'mascot-still')} />
      ) : (
        <img src={image} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken(image)} className="relative size-full object-cover" />
      )}
    </span>
  );
}

export function Avatar({ name, src, slug, size = 'md', kind = 'user', status, mood, still = false, brand = false, className }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const dot = status && <StatusDot status={status} className={cn('absolute -right-0.5 -bottom-0.5 ring-2 ring-bg', DOT[size])} />;

  if (kind === 'agent') {
    const live = mood && LIVE_SIZES.has(size) ? mood : null;
    return (
      <AgentFrame name={name} live={live} dot={dot} className={className}>
        <PlushAgent name={name} src={src} slug={slug} size={size} live={live} still={still} brand={brand} broken={broken} onBroken={setBroken} />
      </AgentFrame>
    );
  }

  const photo = src && isImageAvatar(src) && src !== broken ? src : null;
  const shape = 'rounded-full';
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      {photo ? (
        <img src={photo} alt={name} referrerPolicy="no-referrer" onError={() => setBroken(photo)} className={cn(sizes[size], shape, 'object-cover')} />
      ) : (
        <span
          className={cn(sizes[size], shape, 'inline-flex items-center justify-center bg-raised font-semibold tracking-tight text-ink select-none')}
          role="img"
          aria-label={name}
          title={size === 'xs' ? name : undefined}
        >
          {monogram(name, size)}
        </span>
      )}
      {dot}
    </span>
  );
}
