import { Link, useNavigate } from '@tanstack/react-router';
import type { NavItem } from '@/module-api';
import { ModuleSlot } from '@/lib/slots';
import { cn, Menu } from '@/ui';
import { UserMenu } from '../UserMenu';
import { menuLabel } from './MainMenu';
import { footerNavItems, HELP_NAV_ITEM, useNavItems, useNoViews } from './nav';

const FOOT_BUTTON =
  'relative grid size-control-md shrink-0 place-items-center rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:size-touch';

const footTone = (active: boolean) => (active ? 'bg-selected text-ink' : 'text-muted hover:bg-selected hover:text-ink');

function FootLink({ item, active, count }: { item: NavItem; active: boolean; count: number }) {
  const Icon = item.icon;
  const label = menuLabel(item, count);
  return (
    <Link to={item.to} aria-label={label} title={label} aria-current={active ? 'page' : undefined} className={cn(FOOT_BUTTON, footTone(active))}>
      <Icon className="size-4" strokeWidth={1.8} aria-hidden />
      {count > 0 && <span aria-hidden data-foot-mark className="absolute top-1 right-1 size-1.5 rounded-full bg-muted" />}
    </Link>
  );
}

function CountedFootLink({ item, active, useBadge }: { item: NavItem; active: boolean; useBadge: () => number }) {
  return <FootLink item={item} active={active} count={useBadge()} />;
}

function HelpMenu({ item, active }: { item: NavItem; active: boolean }) {
  const navigate = useNavigate();
  const views = (item.useViews ?? useNoViews)();
  const Icon = item.icon;
  return (
    <Menu
      align="end"
      items={views.map((view) => {
        const ViewIcon = view.icon;
        return { label: view.label, ...(ViewIcon ? { icon: <ViewIcon /> } : {}), onSelect: view.onSelect ?? (() => void navigate({ to: view.to } as never)) };
      })}
      trigger={(p) => (
        <button {...p} type="button" aria-label={item.label} title={item.label} className={cn(FOOT_BUTTON, footTone(active))}>
          <Icon className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
      )}
    />
  );
}

function FootEntry({ item, active }: { item: NavItem; active: boolean }) {
  if (item.to === HELP_NAV_ITEM.to) return <HelpMenu item={item} active={active} />;
  return item.useBadge ? <CountedFootLink item={item} active={active} useBadge={item.useBadge} /> : <FootLink item={item} active={active} count={0} />;
}

export function MenuFoot({ active, drawer }: { active: NavItem | null; drawer: boolean }) {
  return (
    <div className="flex items-center gap-0.5">
      <UserMenu />
      <div className="ml-auto flex items-center gap-0.5">
        {footerNavItems(useNavItems()).map((item) => (
          <FootEntry key={item.to} item={item} active={active?.to === item.to} />
        ))}
        {!drawer && <ModuleSlot name="shell.topbar.end" props={{ variant: 'menu' }} />}
      </div>
    </div>
  );
}
