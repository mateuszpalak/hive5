export function FoldTitle({ title, changed }: { title: string; changed: string[] }) {
  return (
    <span className="block text-small font-medium whitespace-normal text-muted">
      {title}
      {changed.length > 0 && <span className="font-normal text-ink">: {changed.join(' · ')}</span>}
    </span>
  );
}
