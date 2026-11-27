import type { AgentStatus, PresenceStatus } from '@hive/contracts';
import { cn } from './cn';
import { StatusDot } from './Badge';

const sizes = { xs: 'size-5 text-[9px]', sm: 'size-7 text-[11px]', md: 'size-9 text-sm', lg: 'size-12 text-base', xl: 'size-16 text-xl' } as const;
/** brand-harmonious tones defined in styles.css (.avatar-tone-N sets --av-bg/--av-fg for light and dark) */
const TONES = 8;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0]![0] ?? '') + (parts.length > 1 ? (parts.at(-1)![0] ?? '') : '')).toUpperCase();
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
  src?: string | null;
  size?: keyof typeof sizes;
  /** agents get a rounded-square shape */
  kind?: 'user' | 'agent';
  status?: AgentStatus | PresenceStatus;
  className?: string;
}

export function Avatar({ name, src, size = 'md', kind = 'user', status, className }: AvatarProps) {
  const shape = kind === 'agent' ? 'rounded-lg' : 'rounded-full';
  const isEmoji = src && !/^(https?:|data:|\/)/.test(src);
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      {src && !isEmoji ? (
        <img src={src} alt={name} referrerPolicy="no-referrer" className={cn(sizes[size], shape, 'object-cover')} />
      ) : (
        <span className={cn(sizes[size], shape, 'inline-flex items-center justify-center font-semibold tracking-tight select-none', isEmoji ? 'bg-surface-3' : colorFor(name))} aria-label={name}>
          {isEmoji ? src : initials(name)}
        </span>
      )}
      {status && <StatusDot status={status} className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-surface" />}
    </span>
  );
}
