import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button, cn } from '@/ui';

/** Building blocks for module sidebar sections (consistent look). */
export function SidebarHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="group flex items-center justify-between px-2 pb-1 text-xs font-semibold tracking-wide text-sidebar-muted uppercase">
      <span>{children}</span>
      {action}
    </div>
  );
}

export function SidebarItem({
  active,
  icon,
  label,
  trailing,
  onClick,
  muted,
}: {
  active?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  muted?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[15px] transition-colors',
        active ? 'bg-sidebar-active text-white' : 'hover:bg-sidebar-hover',
        muted && !active && 'text-sidebar-muted',
      )}
    >
      {icon && <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

export function SidebarAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick} className="size-6 text-sidebar-muted hover:bg-sidebar-hover hover:text-white">
      <Plus className="size-3.5" />
    </Button>
  );
}
