import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { ModuleSlot } from '@/lib/slots';
import { OrgProjectSwitcher, SearchButton, SECTION_SIDEBAR_ID } from './Sidebar';
import { registerTopBarSlot, TopBarButton } from './top-bar-slots';
import { shellMessages } from './messages';

const IS_MAC = detectMac();
export const SIDEBAR_TOGGLE_SHORTCUT = 'mod+\\';

const centerRef = registerTopBarSlot('center');
const actionsRef = registerTopBarSlot('actions');

export function TopBar({ collapsed, onToggleSidebar }: { collapsed: boolean; onToggleSidebar: () => void }) {
  const label = collapsed ? shellMessages.t('sidebar.expand') : shellMessages.t('sidebar.collapse');
  return (
    <header className="titlebar-pad hidden h-10 shrink-0 items-center gap-3 pr-2 pl-3.5 md:flex">
      <div className="flex min-w-0 shrink items-center gap-2">
        <TopBarButton
          aria-label={label}
          title={`${label} (${formatShortcut(SIDEBAR_TOGGLE_SHORTCUT, IS_MAC)})`}
          aria-controls={SECTION_SIDEBAR_ID}
          aria-expanded={!collapsed}
          onClick={onToggleSidebar}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </TopBarButton>
        <OrgProjectSwitcher variant="bar" />
      </div>
      <div ref={centerRef} data-top-bar-slot="center" className="flex h-full min-w-0 flex-1 items-center gap-1" />
      <div className="flex shrink-0 items-center gap-1">
        <SearchButton variant="bar" />
        <ModuleSlot name="shell.topbar.end" props={{ variant: 'bar' }} />
        <div ref={actionsRef} data-top-bar-slot="actions" className="flex items-center gap-1 empty:hidden" />
      </div>
    </header>
  );
}
