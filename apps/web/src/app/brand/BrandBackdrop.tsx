import type { CSSProperties } from 'react';

const GLOW: CSSProperties = {
  backgroundImage: 'radial-gradient(600px 300px at 50% -60px, color-mix(in srgb, var(--color-honey) 16%, transparent), transparent 70%)',
};

const PANEL_GLOW: CSSProperties = {
  backgroundImage: 'radial-gradient(420px 420px at 50% 55%, color-mix(in srgb, var(--color-honey) 18%, transparent), transparent 70%)',
};

const DOTS: CSSProperties = {
  backgroundImage: 'radial-gradient(var(--color-line) 1px, transparent 1px)',
  backgroundSize: '22px 22px',
};

export function BrandGlow() {
  return <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-80" style={GLOW} />;
}

export function BrandPanelBackdrop() {
  return (
    <>
      <div aria-hidden className="pointer-events-none absolute inset-0" style={PANEL_GLOW} />
      <div aria-hidden className="pointer-events-none absolute inset-0" style={DOTS} />
    </>
  );
}
