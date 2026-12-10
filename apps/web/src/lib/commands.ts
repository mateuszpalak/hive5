import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { PaletteCommand } from '@/module-api';

const sources = new Map<string, readonly PaletteCommand[]>();
const listeners = new Set<() => void>();
let snapshot: readonly PaletteCommand[] = [];

function rebuild(): void {
  snapshot = [...sources.values()].flat();
  listeners.forEach((l) => l());
}

export function registerPaletteCommands(source: string, commands: readonly PaletteCommand[]): () => void {
  sources.set(source, commands);
  rebuild();
  return () => {
    if (sources.get(source) !== commands) return;
    sources.delete(source);
    rebuild();
  };
}

export function registeredPaletteCommands(): readonly PaletteCommand[] {
  return snapshot;
}

export function onPaletteCommandsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useRegisteredPaletteCommands(): readonly PaletteCommand[] {
  return useSyncExternalStore(onPaletteCommandsChange, registeredPaletteCommands, registeredPaletteCommands);
}

export function usePaletteCommands(source: string, commands: readonly PaletteCommand[]): void {
  const latest = useRef(commands);
  latest.current = commands;
  const signature = commands.map((c) => `${c.id}\u0000${c.label}\u0000${c.hint ?? ''}\u0000${c.to ?? ''}`).join('\u0001');
  useEffect(() => {
    const stable = latest.current.map((c) => ({
      ...c,
      ...(c.run ? { run: (ctx: Parameters<NonNullable<PaletteCommand['run']>>[0]) => latest.current.find((x) => x.id === c.id)?.run?.(ctx) } : {}),
    }));
    return registerPaletteCommands(source, stable);
  }, [source, signature]);
}

export type PaletteMode = 'search' | 'new-message';

const openListeners = new Set<(mode: PaletteMode) => void>();

export function openCommandPalette(mode: PaletteMode = 'search'): void {
  openListeners.forEach((l) => l(mode));
}

export function onOpenCommandPalette(fn: (mode: PaletteMode) => void): () => void {
  openListeners.add(fn);
  return () => openListeners.delete(fn);
}

const helpListeners = new Set<() => void>();
export function openShortcutsHelp(): void {
  helpListeners.forEach((l) => l());
}
export function onOpenShortcutsHelp(fn: () => void): () => void {
  helpListeners.add(fn);
  return () => helpListeners.delete(fn);
}
