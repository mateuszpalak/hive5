import { useLayoutEffect, useRef } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { fadeEase, sectionEnter } from '@/ui';

const RISE_PX = 8;
const START_OPACITY = 0.5;

export function sectionOf(pathname: string): string {
  return pathname.split('/').find(Boolean) ?? '';
}

export function useSectionEntrance(pathname: string) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const section = sectionOf(pathname);
  const previous = useRef(section);
  useLayoutEffect(() => {
    if (previous.current === section) return;
    previous.current = section;
    const el = ref.current;
    if (!el) return;
    const controls = reduced ? animate(el, { opacity: [START_OPACITY, 1] }, { duration: 0.12, ease: fadeEase }) : animate(el, { opacity: [START_OPACITY, 1], y: [RISE_PX, 0] }, sectionEnter);
    void controls.then(() => {
      el.style.transform = '';
    });
    return () => controls.complete();
  }, [section, reduced]);
  return ref;
}
