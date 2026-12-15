import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const HeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

export const SettingsHeaderSlot = HeaderSlot.Provider;

export function SettingsPageAction({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlot);
  if (slot === undefined) return <>{children}</>;
  return slot ? createPortal(children, slot) : null;
}
