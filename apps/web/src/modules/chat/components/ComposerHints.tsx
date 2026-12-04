import { Kbd } from '@/ui';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/**
 * D70: what the keyboard does in the composer, at the bottom of its "+" menu (it used to be a line
 * under the field). The keys themselves are unchanged: Enter sends, Shift+Enter adds a line.
 */
export function ComposerHints({ commands, files }: { commands: boolean; files: boolean }) {
  const rows: [keys: string[], label: string][] = [
    [['Enter'], tr('composer.hintSend')],
    [['Shift', 'Enter'], tr('composer.hintNewLine')],
    [['@'], tr('composer.hintMention')],
    ...(commands ? ([[['/'], tr('composer.hintCommands')]] as [string[], string][]) : []),
  ];
  return (
    <div className="flex flex-col gap-1.5 pb-0.5 font-normal" data-testid="composer-hints">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1">
        {rows.map(([keys, label]) => (
          <div key={label} className="contents">
            <dt className="flex items-center gap-0.5">
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </dt>
            <dd className="text-muted">{label}</dd>
          </div>
        ))}
      </dl>
      <p className="max-w-56 text-subtle">{files ? tr('composer.hintFormatFiles') : tr('composer.hintFormat')}</p>
    </div>
  );
}
