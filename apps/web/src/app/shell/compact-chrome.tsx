import { createContext, useContext } from 'react';
import { guideChatWindow, platform } from '@/platform';

const CompactChromeContext = createContext(platform.windowRole === 'guide-chat');

export const CompactChrome = CompactChromeContext.Provider;

export function useCompactChrome(): boolean {
  return useContext(CompactChromeContext);
}

export function openInMainWindow(path: string): Promise<void> {
  return guideChatWindow.openInApp(path);
}

export function closeCompactWindow(): Promise<void> {
  return guideChatWindow.close();
}
