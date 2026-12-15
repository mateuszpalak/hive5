import type { ReactNode } from 'react';
import { ArrowLeft, MoreHorizontal } from 'lucide-react';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { Button } from './Button';
import { cn } from './cn';
import { Menu, type MenuItem } from './Menu';
import { uiMessages } from './messages';

export interface FormPrimaryAction {
  label: string;
  form?: string;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  shortcut?: string;
}

export interface FormHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  onCancel: () => void;
  backLabel?: string;
  cancelLabel?: string;
  secondary?: ReactNode;
  primary?: FormPrimaryAction;
  actionsSlot?: (el: HTMLDivElement | null) => void;
  more?: MenuItem[];
}

export function shortcutTooltip(label: string, keys: string | undefined, isMac = detectMac()): string | undefined {
  return keys ? uiMessages.t('form.shortcut', { label, keys: formatShortcut(keys, isMac) }) : undefined;
}

export type FormHeaderActionsProps = Pick<FormHeaderProps, 'onCancel' | 'cancelLabel' | 'secondary' | 'primary' | 'actionsSlot' | 'more'>;

export function FormHeaderActions({ onCancel, cancelLabel, secondary, primary, actionsSlot, more, className }: FormHeaderActionsProps & { className?: string }) {
  return (
    <div className={cn('ml-auto flex items-center gap-2', className)}>
      {more && more.length > 0 && (
        <Menu
          align="end"
          items={more}
          trigger={(p) => (
            <Button {...p} ref={p.ref as never} variant="ghost" size="icon-sm" aria-label={uiMessages.t('form.more')} title={uiMessages.t('form.more')}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        />
      )}
      {actionsSlot ? (
        <div ref={actionsSlot} className="contents" />
      ) : (
        <>
          <Button variant="ghost" className="max-sm:hidden" onClick={onCancel} data-form-cancel>
            {cancelLabel ?? uiMessages.t('cancel')}
          </Button>
          {secondary}
          {primary && (
            <Button
              type={primary.form ? 'submit' : 'button'}
              form={primary.form}
              variant="primary"
              icon={primary.icon}
              loading={primary.loading}
              disabled={primary.disabled}
              onClick={primary.onClick}
              title={shortcutTooltip(primary.label, primary.shortcut)}
              data-form-primary
            >
              {primary.label}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function FormHeader({ title, description, status, onCancel, backLabel, topBar, ...actions }: FormHeaderProps & { topBar?: boolean }) {
  const desktopHidden = topBar && 'md:hidden';
  return (
    <div data-page-header data-form-header className={cn('flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-3 sm:gap-3 sm:px-6', topBar && 'md:sr-only')}>
      <Button
        variant="ghost"
        size="icon-sm"
        className={cn('-ml-1', desktopHidden)}
        onClick={onCancel}
        aria-label={backLabel ?? uiMessages.t('form.back')}
        title={backLabel ?? uiMessages.t('form.back')}
      >
        <ArrowLeft className="size-4" />
      </Button>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-lg sm:text-xl">{title}</h1>
          {status && <span className={cn('contents', desktopHidden)}>{status}</span>}
        </div>
        {description && <p className="truncate text-sm text-muted">{description}</p>}
      </div>
      <FormHeaderActions onCancel={onCancel} {...actions} className={desktopHidden || undefined} />
    </div>
  );
}
