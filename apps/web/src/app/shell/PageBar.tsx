import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, MoreHorizontal } from 'lucide-react';
import { Button, cn, FormHeader, Menu, type FormHeaderProps, type MenuItem } from '@/ui';
import { TopBarSlot } from '../top-bar-slots';
import { shellMessages } from '../messages';

export type PageBack = { to: string; params?: Readonly<Record<string, string>>; search?: Readonly<Record<string, unknown>>; label?: string } | { onClick: () => void; label?: string };

export interface PageBarProps {
  title?: ReactNode;
  heading?: boolean;
  status?: ReactNode;
  actions?: ReactNode;
  back?: PageBack;
  className?: string;
}

const BACK_CLASS =
  'grid size-control-md shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&>svg]:size-4';

function BackButton({ back }: { back: PageBack }) {
  const label = back.label ?? shellMessages.t('topbar.back');
  if ('onClick' in back) {
    return (
      <button type="button" aria-label={label} title={label} onClick={back.onClick} className={BACK_CLASS}>
        <ArrowLeft aria-hidden />
      </button>
    );
  }
  return (
    <Link to={back.to as never} params={back.params as never} search={back.search as never} aria-label={label} title={label} className={BACK_CLASS}>
      <ArrowLeft aria-hidden />
    </Link>
  );
}

export function TopBarStatus({ children }: { children: ReactNode }) {
  return (
    <TopBarSlot name="center">
      <div className="flex min-w-0 items-center gap-2 pl-1">{children}</div>
    </TopBarSlot>
  );
}

export function TopBarActions({ children }: { children: ReactNode }) {
  return (
    <TopBarSlot name="actions">
      <div className="flex items-center gap-2 pr-1">{children}</div>
    </TopBarSlot>
  );
}

export function PageMenu({ items, label }: { items: MenuItem[]; label: string }) {
  if (items.length === 0) return null;
  const menu = (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <Button {...p} variant="ghost" size="icon" className="text-muted" aria-label={label} title={label}>
          <MoreHorizontal className="size-4" />
        </Button>
      )}
    />
  );
  return (
    <>
      <TopBarActions>{menu}</TopBarActions>
      <span data-page-menu="phone" className="contents md:hidden">
        {menu}
      </span>
    </>
  );
}

export function PageBar({ title, heading = true, status, actions, back, className }: PageBarProps) {
  return (
    <>
      <div
        data-page-header
        className={cn(
          'flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-2 py-1.5 md:px-3',
          !status && !actions && (heading && title ? 'md:sr-only' : 'md:hidden'),
          className,
        )}
      >
        {back && (
          <span className="contents md:hidden">
            <BackButton back={back} />
          </span>
        )}
        {title &&
          (heading ? (
            <h1 className={cn('min-w-0 flex-1 basis-32 truncate text-sm font-medium text-ink', (status || actions) && 'md:sr-only')}>{title}</h1>
          ) : (
            <p className="min-w-0 flex-1 basis-32 truncate text-sm font-medium text-ink md:hidden">{title}</p>
          ))}
        {status && <div className="flex min-w-0 shrink-0 items-center gap-2">{status}</div>}
        {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </>
  );
}

export function FormBar({ more = [], ...props }: Omit<FormHeaderProps, 'menu'> & { more?: MenuItem[] | undefined }) {
  return <FormHeader {...props} menu={<PageMenu label={shellMessages.t('topbar.more')} items={more} />} />;
}
