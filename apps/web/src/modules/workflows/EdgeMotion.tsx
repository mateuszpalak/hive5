import { useEffect, useRef } from 'react';
import { animate } from 'motion/react';

const LIGHT_SECONDS = 1.9;
const LIGHT_PHASES = [0, 0.5];
const BEE_SIZE = 30;
const BEE_RATIO = 540 / 480;
const BEE_SECONDS = 0.95;

export function FlowingLights({ path, color }: { path: string; color: string }) {
  return (
    <g aria-hidden data-testid="edge-lights" pointerEvents="none">
      {LIGHT_PHASES.map((phase) => (
        <circle key={phase} r={3.5} fill={color} opacity={0}>
          <animateMotion
            path={path}
            dur={`${LIGHT_SECONDS}s`}
            begin={`${-phase * LIGHT_SECONDS}s`}
            repeatCount="indefinite"
            calcMode="spline"
            keyTimes="0;1"
            keyPoints="0;1"
            keySplines="0.4 0.1 0.6 0.9"
          />
          <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.15;0.85;1" dur={`${LIGHT_SECONDS}s`} begin={`${-phase * LIGHT_SECONDS}s`} repeatCount="indefinite" />
        </circle>
      ))}
    </g>
  );
}

export function TravellingBee({ path, onLanded }: { path: string; onLanded: () => void }) {
  const line = useRef<SVGPathElement>(null);
  const bee = useRef<SVGImageElement>(null);
  const landed = useRef(onLanded);
  landed.current = onLanded;
  useEffect(() => {
    const way = line.current;
    if (!way || typeof way.getTotalLength !== 'function') {
      landed.current();
      return;
    }
    const length = way.getTotalLength();
    const controls = animate(0, 1, {
      duration: BEE_SECONDS,
      ease: [0.645, 0.045, 0.355, 1],
      onUpdate: (share) => {
        const at = way.getPointAtLength(length * share);
        const sway = Math.sin(share * Math.PI * 4);
        bee.current?.setAttribute('transform', `translate(${at.x + sway * 5} ${at.y}) rotate(${sway * 10})`);
        bee.current?.setAttribute('opacity', String(Math.min(1, share * 8, (1 - share) * 8)));
      },
      onComplete: () => landed.current(),
    });
    return () => controls.stop();
  }, []);
  return (
    <g aria-hidden data-testid="edge-bee" pointerEvents="none">
      <path ref={line} d={path} fill="none" stroke="none" />
      <image ref={bee} href="/splash/bee.webp" width={BEE_SIZE} height={BEE_SIZE * BEE_RATIO} x={-BEE_SIZE / 2} y={(-BEE_SIZE * BEE_RATIO) / 2} opacity={0} />
    </g>
  );
}
