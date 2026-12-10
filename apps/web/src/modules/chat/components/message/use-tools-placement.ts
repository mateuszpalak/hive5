import { useLayoutEffect, useRef, useState } from 'react';
import { measureToolsPlacement, type ToolsPlacement } from '../tools-placement';

export type ToolsAt = { placement: ToolsPlacement; offset: number };

export function useToolsPlacement(highlighted: boolean | undefined) {
  const toolsRef = useRef<HTMLDivElement>(null);
  const [toolsAt, setToolsAt] = useState<ToolsAt>({ placement: 'beside', offset: 6 });
  const placeTools = () => {
    const el = toolsRef.current;
    const next = el?.parentElement?.getAttribute('data-chat-part') === 'bubble' ? measureToolsPlacement(el) : null;
    if (next) setToolsAt((prev) => (prev.placement === next.placement && prev.offset === next.offset ? prev : next));
  };
  useLayoutEffect(() => {
    if (highlighted) placeTools();
  }, [highlighted]);
  return { toolsRef, toolsAt, placeTools };
}
