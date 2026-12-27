import { Check, Copy } from 'lucide-react';
import { Button } from './Button';
import { useCopy } from './copy';
import { uiMessages } from './messages';

export interface CopyFieldProps {
  text: string;
  label?: string;
  testId?: string;
}

export function CopyField({ text, label, testId }: CopyFieldProps) {
  const { t } = uiMessages.useT();
  const { copied, copy } = useCopy();
  const caption = copied ? t('copy.done') : t('copy.action');
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-lg border border-line bg-panel p-1 pl-3">
      <code className="min-w-0 flex-1 self-center py-1 font-mono text-xs break-all whitespace-pre-wrap text-ink" aria-label={label} data-testid={testId}>
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0"
        icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        aria-label={label && !copied ? t('copy.labelled', { label }) : undefined}
        onClick={() => void copy(text)}
      >
        <span aria-live="polite">{caption}</span>
      </Button>
    </div>
  );
}
