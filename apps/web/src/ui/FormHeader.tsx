import type { ReactNode } from 'react';
import { ArrowLeft, MoreHorizontal } from 'lucide-react';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { Button } from './Button';
import { Menu, type MenuItem } from './Menu';
import { uiMessages } from './messages';

export interface FormPrimaryAction {
  /** "Create …" for a new item, "Save" for an edit */
  label: string;
  /** id of the `<form>` the button submits (the header sits outside the form) */
  form?: string;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  /** keyboard shortcut that also submits (e.g. `mod+s`): shown only in the button's tooltip */
  shortcut?: string;
}

export interface FormHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** a chip next to the title (e.g. "Draft", "Published") */
  status?: ReactNode;
  /** the back arrow and Cancel do the same: leave the form (a leave guard asks first when dirty) */
  onCancel: () => void;
  /** accessible name of the back arrow (default "Back") */
  backLabel?: string;
  cancelLabel?: string;
  /** a secondary action (e.g. "Save draft"), drawn as an outline button between Cancel and the primary */
  secondary?: ReactNode;
  /** the one primary action; required unless `actionsSlot` is given */
  primary?: FormPrimaryAction;
  /**
   * For a form that draws its own [Cancel] [Primary] (it changes with the form's step): the header
   * gives it this element to portal them into, instead of drawing Cancel and the primary itself.
   */
  actionsSlot?: (el: HTMLDivElement | null) => void;
  /** the "…" menu: other actions, destructive ones (Delete) last */
  more?: MenuItem[];
}

/** The primary's tooltip: `Save (⌘S)` on macOS, `Save (Ctrl+S)` elsewhere. */
export function shortcutTooltip(label: string, keys: string | undefined, isMac = detectMac()): string | undefined {
  return keys ? uiMessages.t('form.shortcut', { label, keys: formatShortcut(keys, isMac) }) : undefined;
}

/**
 * D62: the header of every full-page create / edit form. Left: back arrow and title. Right, in this
 * order: the "…" menu (if any), Cancel, an optional secondary action, the one primary action. The
 * header stays put while the form scrolls, so there is no second set of buttons at the bottom.
 */
export function FormHeader({ title, description, status, onCancel, backLabel, cancelLabel, secondary, primary, actionsSlot, more }: FormHeaderProps) {
  return (
    <div data-page-header data-form-header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface/85 px-3 py-3 backdrop-blur-md sm:gap-3 sm:px-6">
      <Button variant="ghost" size="icon-sm" className="-ml-1" onClick={onCancel} aria-label={backLabel ?? uiMessages.t('form.back')} title={backLabel ?? uiMessages.t('form.back')}>
        <ArrowLeft className="size-4" />
      </Button>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-xl leading-tight">{title}</h1>
          {status}
        </div>
        {description && <p className="truncate text-sm text-muted">{description}</p>}
      </div>
      <div className="ml-auto flex items-center gap-2">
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
            {/* on phones the back arrow is the way out; the label needs the room */}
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
    </div>
  );
}
