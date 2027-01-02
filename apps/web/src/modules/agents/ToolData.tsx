import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, cn, useCopy } from '@/ui';
import { runMessages } from './run.messages';
import { readableInput, readableOutput, type ToolItem } from './tool-data';

const { t } = runMessages;

const LONG_TEXT = 900;
const LONG_LINES = 8;
const PREVIEW_TEXT = 4000;

const isLong = (text: string) => text.length > LONG_TEXT || text.split('\n', LONG_LINES + 1).length > LONG_LINES;

function DataBlock({ label, text, error = false }: { label: string; text: string; error?: boolean }) {
  const [full, setFull] = useState(false);
  const { copied, copy } = useCopy();
  const long = isLong(text);
  const cut = long && !full;
  return (
    <div className="min-w-0">
      <div className="flex min-h-control-sm items-center justify-between gap-2">
        <p className={cn('text-xs font-medium', error ? 'text-danger' : 'text-muted')}>{label}</p>
        {text && (
          <Button
            size="sm"
            variant="ghost"
            icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            aria-label={copied ? undefined : t('data.copy', { label })}
            onClick={() => void copy(text)}
          >
            <span aria-live="polite">{copied ? t('data.copied') : t('data.copyShort')}</span>
          </Button>
        )}
      </div>
      <pre
        className={cn(
          'rounded-lg bg-fill px-3 py-2 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap text-ink',
          cut ? 'max-h-32 overflow-hidden mask-b-from-50%' : 'max-h-96 overflow-auto scrollbar-thin',
        )}
      >
        {cut ? text.slice(0, PREVIEW_TEXT) : text || '–'}
      </pre>
      {long && (
        <button
          type="button"
          aria-expanded={full}
          onClick={() => setFull((f) => !f)}
          className="inline-flex min-h-control-sm items-center text-xs font-medium text-link underline-offset-2 hover:text-link-hover hover:underline"
        >
          {full ? t('collapse') : t('work.showAll', { count: text.length })}
        </button>
      )}
    </div>
  );
}

export function ToolData({ tool }: { tool: ToolItem }) {
  const input = readableInput(tool.input);
  return (
    <div className="space-y-1">
      <DataBlock label={t(input.kind === 'input' ? 'input' : `data.${input.kind}`)} text={input.text} />
      {tool.done ? (
        <DataBlock label={tool.isError ? t('error') : t('result')} text={readableOutput(tool.output)} error={tool.isError} />
      ) : (
        <p className="text-xs text-muted">{t('work.waitingResult')}</p>
      )}
    </div>
  );
}
