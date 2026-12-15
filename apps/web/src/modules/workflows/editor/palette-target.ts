import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { WorkflowNodeKind } from '@hive/contracts';
import { usePanelCollapsed } from '@/shell';

export interface PaletteTarget {
  decideSupported: boolean;
  onAdd: (kind: WorkflowNodeKind) => void;
}

let current: PaletteTarget | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePaletteTarget(): PaletteTarget | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

export function useProvidePaletteTarget(decideSupported: boolean, onAdd: (kind: WorkflowNodeKind) => void): boolean {
  const add = useRef(onAdd);
  useEffect(() => {
    add.current = onAdd;
  });
  const target = useMemo<PaletteTarget>(() => ({ decideSupported, onAdd: (kind) => add.current(kind) }), [decideSupported]);
  useEffect(() => {
    current = target;
    emit();
    return () => {
      if (current !== target) return;
      current = null;
      emit();
    };
  }, [target]);
  return usePanelCollapsed()[0];
}
