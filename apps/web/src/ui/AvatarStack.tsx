import { Avatar, AVATAR_BOX, type AvatarSize } from './Avatar';
import { cn } from './cn';
import { uiMessages } from './messages';

export interface AvatarStackMember {
  /** stable key (a user or agent id) */
  id: string;
  name: string;
  /** user: photo URL; agent: emoji or image URL */
  src?: string | null;
  slug?: string | null;
  kind?: 'user' | 'agent';
}

export interface AvatarStackProps {
  members: readonly AvatarStackMember[];
  /** how many slots at most; past it the last slot becomes "+N" */
  max?: number;
  size?: AvatarSize;
  /**
   * `row`: faces overlapping left to right (headers, pills);
   * `cluster`: up to three small faces packed into a 36 px square (the face slot of a list row)
   */
  layout?: 'row' | 'cluster';
  /** the ring that separates overlapping faces; match it to the background (e.g. `ring-sidebar`) */
  ringClassName?: string;
  /** an accessible name for the whole stack; without it the stack is decorative (the names are next to it) */
  label?: string;
  className?: string;
}

/** Who fills the slots: every member when they fit, otherwise `max - 1` faces and the rest counted. */
export function stackSlots<T>(members: readonly T[], max: number): { faces: T[]; more: number } {
  const slots = Math.max(1, max);
  if (members.length <= slots) return { faces: [...members], more: 0 };
  const faces = members.slice(0, slots - 1);
  return { faces, more: members.length - faces.length };
}

/** where each slot of a cluster sits in its 36 px square (a pair on the diagonal, three as a triangle) */
const CLUSTER: Readonly<Record<number, readonly string[]>> = {
  1: ['top-2 left-2'],
  2: ['top-0 left-0', 'right-0 bottom-0'],
  3: ['top-0 left-2', 'bottom-0 left-0', 'right-0 bottom-0'],
};

/**
 * PLQ-628: the faces of a group (a group DM's members, people and agents) stacked so they overlap:
 * two or three faces and "+N" for the rest. Neutral surfaces only (D15): the "+N" is a quiet tile.
 */
export function AvatarStack({ members, max = 3, size = 'xs', layout = 'row', ringClassName = 'ring-surface', label, className }: AvatarStackProps) {
  const { faces, more } = stackSlots(members, layout === 'cluster' ? Math.min(max, 3) : max);
  const faceSize: AvatarSize = layout === 'cluster' ? 'xs' : size;
  const slots = [
    ...faces.map((m) => (
      <span key={m.id} data-stack-face className={cn('inline-flex ring-2', m.kind === 'agent' ? 'rounded-[32%]' : 'rounded-full', ringClassName)}>
        <Avatar name={m.name} src={m.src ?? null} slug={m.slug ?? null} kind={m.kind ?? 'user'} size={faceSize} />
      </span>
    )),
    ...(more > 0
      ? [
          <span
            key="more"
            data-stack-more
            title={uiMessages.t('avatars.more', { count: more })}
            className={cn(
              AVATAR_BOX[faceSize],
              'inline-flex items-center justify-center rounded-full bg-surface-3 font-semibold text-muted tabular-nums ring-2',
              faceSize === 'xs' && 'text-2xs',
              ringClassName,
            )}
          >
            +{more}
          </span>,
        ]
      : []),
  ];
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };

  if (layout === 'cluster') {
    const spots = CLUSTER[slots.length] ?? CLUSTER[3]!;
    return (
      <span {...a11y} data-avatar-stack="cluster" className={cn('relative inline-block size-9 shrink-0', className)}>
        {slots.map((slot, i) => (
          <span key={slot.key} className={cn('absolute flex', spots[i])}>
            {slot}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span {...a11y} data-avatar-stack="row" className={cn('inline-flex shrink-0 items-center', size === 'xs' ? '-space-x-1.5' : '-space-x-2', className)}>
      {slots}
    </span>
  );
}
