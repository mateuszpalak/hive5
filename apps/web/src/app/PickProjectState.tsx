import { FolderKanban } from 'lucide-react';
import { Button, EmptyState } from '@/ui';
import { useSession } from './session';

const MAX_SHORTCUTS = 6;

/**
 * D36 / PLQ-460: a screen that works on one project, opened while the top bar says „Wszystkie
 * projekty”. The top bar is the only project context, so the screen has no project select of its
 * own: it asks to pick one there. The buttons are shortcuts that set the same top-bar project
 * (`setProject`), not a second, local choice.
 */
export function PickProjectState({ title, description, className }: { title: string; description: string; className?: string }) {
  const { projects, setProject } = useSession();
  const shortcuts = projects.slice(0, MAX_SHORTCUTS);
  return (
    <EmptyState
      className={className}
      icon={<FolderKanban />}
      title={title}
      description={description}
      action={
        shortcuts.length > 0 && (
          <div className="flex max-w-md flex-wrap justify-center gap-2">
            {shortcuts.map((p) => (
              <Button key={p.id} variant="secondary" size="sm" icon={<FolderKanban className="size-4" />} onClick={() => setProject(p.id)}>
                {p.name}
              </Button>
            ))}
          </div>
        )
      }
    />
  );
}
