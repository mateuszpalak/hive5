/**
 * D70: the day label between messages, small muted type in the middle of the column. It sticks to
 * the top while its day scrolls by. MessageList renders it as the first child of its day's block
 * (PLQ-625), so it sticks only inside that day and the next day's label pushes it away instead of
 * piling on top of it. Because it sticks, it is a pill with its own fill (a step lighter than the plane and
 * the bubbles) and a faint stroke: messages passing under it never show through its text. The
 * full-width row around the pill lets clicks through to the messages under it.
 */
export function DaySeparator({ label }: { label: string }) {
  return (
    <div className="pointer-events-none sticky top-0 z-10 flex justify-center px-4 pt-3 pb-1 md:px-5" data-chat-day="">
      <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 dark:bg-surface-3 text-xs leading-4 font-medium text-muted first-letter:uppercase">{label}</span>
    </div>
  );
}
