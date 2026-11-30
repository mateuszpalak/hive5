import { Card, CardHeader } from '@/ui';
import { AppearanceControls } from './AppearanceControls';
import { AppearancePreview } from './AppearancePreview';
import { useChatAppearance } from './appearance';

/** Settings → Appearance: how the chat looks for me, with a live preview next to the choices. */
export function ChatAppearanceCard() {
  const [appearance, set] = useChatAppearance();
  return (
    <Card>
      <CardHeader title="Wygląd rozmowy" description="Tylko dla Ciebie, na każdym urządzeniu. Zmiany widać od razu." />
      <div className="grid gap-5 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-start">
        <AppearanceControls value={appearance} onChange={set} />
        <figure className="flex min-w-0 flex-col gap-1.5">
          <AppearancePreview appearance={appearance} />
          <figcaption className="text-xs text-muted">Podgląd</figcaption>
        </figure>
      </div>
    </Card>
  );
}
