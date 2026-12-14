import { AGENT_RADIUS, Avatar, AVATAR_BOX, type AvatarSize } from './Avatar';
import { cn } from './cn';
import { uiMessages } from './messages';

export interface AvatarStackMember {
  id: string;
  name: string;
  src?: string | null;
  slug?: string | null;
  kind?: 'user' | 'agent';
}

export interface AvatarStackProps {
  members: readonly AvatarStackMember[];
  max?: number;
  size?: AvatarSize;
  layout?: 'row' | 'cluster';
  ringClassName?: string;
  label?: string;
  className?: string;
}

export function stackSlots<T>(members: readonly T[], max: number): { faces: T[]; more: number } {
  const slots = Math.max(1, max);
  if (members.length <= slots) return { faces: [...members], more: 0 };
  const faces = members.slice(0, slots - 1);
  return { faces, more: members.length - faces.length };
}

const CLUSTER: Readonly<Record<number, readonly string[]>> = {
  1: ['top-1.5 left-1.5'],
  2: ['top-0 left-0', 'right-0 bottom-0'],
  3: ['top-0 left-1.5', 'bottom-0 left-0', 'right-0 bottom-0'],
};

export function AvatarStack({ members, max = 3, size = 'xs', layout = 'row', ringClassName = 'ring-surface', label, className }: AvatarStackProps) {
  const { faces, more } = stackSlots(members, layout === 'cluster' ? Math.min(max, 3) : max);
  const faceSize: AvatarSize = layout === 'cluster' ? 'xs' : size;
  const slots = [
    ...faces.map((m) => (
      <span key={m.id} data-stack-face className={cn('inline-flex ring-2', m.kind === 'agent' ? AGENT_RADIUS[faceSize] : 'rounded-full', ringClassName)}>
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
      <span {...a11y} data-avatar-stack="cluster" className={cn('relative inline-block size-8 shrink-0', className)}>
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
