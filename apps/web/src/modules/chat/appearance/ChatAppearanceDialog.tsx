import { useRouter } from '@tanstack/react-router';
import { Button, Dialog } from '@/ui';
import { AppearanceControls } from './AppearanceControls';
import { AppearancePreview } from './AppearancePreview';
import { useChatAppearance } from './appearance';

/** „Wygląd rozmowy” from the conversation menu: the same choices and preview as Ustawienia → Wygląd. */
export function ChatAppearanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [appearance, set] = useChatAppearance();
  const router = useRouter();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Wygląd rozmowy"
      description="Tylko dla Ciebie, we wszystkich rozmowach i na każdym urządzeniu."
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              onClose();
              router.history.push('/settings?tab=appearance');
            }}
          >
            Otwórz w Ustawieniach
          </Button>
          <Button variant="primary" onClick={onClose}>
            Gotowe
          </Button>
        </>
      }
    >
      {/* the overlay veils the chat behind, so the dialog brings its own preview */}
      <div className="grid gap-5 sm:grid-cols-2 sm:items-start">
        <AppearanceControls value={appearance} onChange={set} />
        <AppearancePreview appearance={appearance} />
      </div>
    </Dialog>
  );
}
