import { cn } from '@/ui';

export function LogoTile({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('grid size-7 shrink-0 place-items-center rounded-md bg-honey text-on-honey', className)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-[58%]">
        <path d="M12 2l8.7 5v10L12 22l-8.7-5V7z M8 11h8 M8 15h8" />
      </svg>
    </span>
  );
}
