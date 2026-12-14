const INK_WINGS = 'color-mix(in srgb, var(--color-ink) 35%, transparent)';
const LIGHT_WINGS = 'rgb(255 255 255 / 0.55)';

export function BrandBee({ hue = 'var(--color-honey)', wings = 'ink', className }: { hue?: string; wings?: 'ink' | 'light'; className?: string }) {
  const wing = wings === 'light' ? LIGHT_WINGS : INK_WINGS;
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={className}>
      <ellipse cx="5.3" cy="5" rx="2.4" ry="3.2" fill={wing} transform="rotate(-25 5.3 5)" />
      <ellipse cx="10.7" cy="5" rx="2.4" ry="3.2" fill={wing} transform="rotate(25 10.7 5)" />
      <circle cx="8" cy="9.6" r="5" fill={hue} />
      <path d="M3.9 9.2h8.2M4.4 11.8h7.2" stroke="var(--color-on-honey)" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="6.3" cy="7.6" r=".55" fill="var(--color-on-honey)" />
      <circle cx="9.7" cy="7.6" r=".55" fill="var(--color-on-honey)" />
    </svg>
  );
}
