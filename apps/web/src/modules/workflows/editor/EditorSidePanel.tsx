import { useState, type ReactNode } from 'react';
import { usePresence } from '@/ui';

export function EditorSidePanel({ open, label, content }: { open: boolean; label: string; content: ReactNode }) {
  const sidePanel = usePresence<HTMLElement>(open);
  if (!sidePanel.mounted) return null;
  return (
    <SidePanelContent open={open} content={content}>
      {(shown) => (
        <aside
          ref={sidePanel.ref}
          data-state={sidePanel.state}
          inert={!open}
          aria-label={label}
          className="absolute inset-x-0 bottom-0 z-10 max-h-[65%] overflow-hidden rounded-t-2xl border-t border-line-strong bg-panel shadow-dialog max-md:motion-sheet md:static md:max-h-none md:w-[340px] md:shrink-0 md:motion-drawer-right md:rounded-none md:border-t-0 md:border-l md:border-line md:shadow-none"
        >
          {shown}
        </aside>
      )}
    </SidePanelContent>
  );
}

function SidePanelContent({ open, content, children }: { open: boolean; content: ReactNode; children: (content: ReactNode) => ReactNode }) {
  const [kept, setKept] = useState<ReactNode>(content);
  if (open && kept !== content) setKept(content);
  return children(open ? content : kept);
}
