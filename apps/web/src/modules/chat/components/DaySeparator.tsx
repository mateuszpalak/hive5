export function DaySeparator({ label }: { label: string }) {
  return (
    <div className="pointer-events-none sticky top-0 z-10 flex justify-center bg-linear-to-b from-bg from-60% to-transparent px-4 pt-3 pb-2 md:px-5" data-chat-day="">
      <span className="rounded-full border border-line bg-panel px-2.5 py-0.5 text-xs leading-4 font-medium text-muted first-letter:uppercase">{label}</span>
    </div>
  );
}
