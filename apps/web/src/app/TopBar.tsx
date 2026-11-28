import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { OrgProjectSwitcher, SearchButton, SECTION_SIDEBAR_ID } from './Sidebar';
import { registerTopBarSlot, TopBarButton } from './top-bar-slots';

const IS_MAC = detectMac();
export const SIDEBAR_TOGGLE_SHORTCUT = 'mod+\\';

const centerRef = registerTopBarSlot('center');
const actionsRef = registerTopBarSlot('actions');
const panelRef = registerTopBarSlot('panel');

/**
 * The desktop window's top row (md+), drawn as window chrome — on macOS it is the title bar: the
 * traffic lights sit at its left (`.titlebar-pad`) and it drags the window (platform/macos.ts:
 * any `<header>` at the top edge).
 *
 *   [traffic lights] [sidebar toggle] [org / project]  [ center slot: title · tabs ]  [search] [actions slot] [panel slot]
 *
 * Screens fill the slots with `<TopBarSlot name="center | actions | panel">` from '@/shell'.
 */
export function TopBar({ hasSidebar, collapsed, onToggleSidebar }: { hasSidebar: boolean; collapsed: boolean; onToggleSidebar: () => void }) {
  const hidden = collapsed || !hasSidebar;
  const label = !hasSidebar ? 'Ta sekcja nie ma panelu bocznego' : collapsed ? 'Pokaż panel boczny' : 'Ukryj panel boczny';
  return (
    <header className="titlebar-pad hidden h-10 shrink-0 items-center gap-3 pr-2 pl-3.5 md:flex">
      <div className="flex min-w-0 shrink items-center gap-2">
        <TopBarButton
          aria-label={label}
          title={hasSidebar ? `${label} (${formatShortcut(SIDEBAR_TOGGLE_SHORTCUT, IS_MAC)})` : label}
          aria-controls={SECTION_SIDEBAR_ID}
          aria-expanded={hasSidebar ? !collapsed : undefined}
          disabled={!hasSidebar}
          onClick={onToggleSidebar}
        >
          {hidden ? <PanelLeftOpen /> : <PanelLeftClose />}
        </TopBarButton>
        <OrgProjectSwitcher variant="bar" />
      </div>
      <div ref={centerRef} data-top-bar-slot="center" className="flex h-full min-w-0 flex-1 items-center gap-1" />
      <div className="flex shrink-0 items-center gap-1">
        <SearchButton variant="bar" />
        <div ref={actionsRef} data-top-bar-slot="actions" className="flex items-center gap-1 empty:hidden" />
        <div ref={panelRef} data-top-bar-slot="panel" className="flex items-center empty:hidden" />
      </div>
    </header>
  );
}
