import { Square } from 'lucide-react';
import { Button, ComposerSendButton, Kbd } from '@/ui';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export interface SendControlsProps {
  editing: boolean;
  stopping: boolean;
  stop: { title: string; onStop: () => void } | null | undefined;
  canSend: boolean;
  sending: boolean;
  empty: boolean;
  waitingForFiles: boolean;
  submitLabel: string | undefined;
  onCancel: (() => void) | undefined;
  onSubmit: () => void;
}

export function SendControls({ editing, stopping, stop, canSend, sending, empty, waitingForFiles, submitLabel, onCancel, onSubmit }: SendControlsProps) {
  if (editing)
    return (
      <div className="flex shrink-0 gap-1">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {tr('cancel')}
        </Button>
        <Button variant="primary" size="sm" loading={sending} disabled={empty} onClick={onSubmit}>
          {submitLabel ?? tr('save')}
        </Button>
      </div>
    );
  if (stopping)
    return (
      <Button variant="outline" size="sm" aria-label={tr('composer.stop')} title={stop!.title} onClick={stop!.onStop} data-testid="composer-stop" className="shrink-0 px-2.5 max-md:rounded-full">
        <Square className="size-3 fill-current" aria-hidden />
        {tr('composer.stopShort')}
        <span className="max-md:hidden">
          <Kbd>Esc</Kbd>
        </span>
      </Button>
    );
  return (
    <>
      {!empty && (
        <span className="pointer-coarse:hidden max-md:hidden" aria-hidden>
          <Kbd>↵</Kbd>
        </span>
      )}
      <ComposerSendButton
        canSend={canSend}
        sending={sending}
        label={tr('composer.send')}
        title={waitingForFiles ? tr('composer.waitForFiles') : tr('composer.sendTitle')}
        onClick={onSubmit}
        testId="composer-send"
      />
    </>
  );
}
