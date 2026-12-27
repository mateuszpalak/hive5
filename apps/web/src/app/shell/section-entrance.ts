import { useEffect, useRef } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { fadeEase, sectionEnter } from '@/ui';

const RISE_PX = 8;

function sectionOf(pathname: string): string {
  return pathname.split('/').filter(Boolean).slice(0, 2).join('/');
}

export function useSectionEntrance(pathname: string) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const section = sectionOf(pathname);
  const previous = useRef(section);
  useEffect(() => {
    if (previous.current === section) return;
    previous.current = section;
    const el = ref.current;
    if (!el) return;
    const controls = reduced ? animate(el, { opacity: [0.6, 1] }, { duration: 0.12, ease: fadeEase }) : animate(el, { opacity: [0, 1], y: [RISE_PX, 0] }, sectionEnter);
    void controls.then(() => {
      el.style.transform = '';
    });
    return () => controls.stop();
  }, [section, reduced]);
  return ref;
}
