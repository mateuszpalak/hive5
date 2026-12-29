import { useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Braces } from 'lucide-react';
import { Button, Input, Menu, Textarea, type MenuItem } from '@/ui';
import { automationsMessages } from '../messages';
import { insertAt, type VariableGroup } from './variables';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;

interface VariableFieldProps {
  id: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  value: string;
  onChange: (value: string) => void;
  groups: VariableGroup[];
  rows?: number;
  placeholder?: string;
  className?: string;
}

type TextControl = HTMLInputElement | HTMLTextAreaElement;

export function VariableField({ value, onChange, groups, rows, className, ...field }: VariableFieldProps) {
  const control = useRef<TextControl | null>(null);
  const selection = useRef<{ start: number; end: number } | null>(null);
  const [caret, setCaret] = useState<{ at: number } | null>(null);

  useLayoutEffect(() => {
    if (!caret || !control.current) return;
    control.current.focus();
    control.current.setSelectionRange(caret.at, caret.at);
    selection.current = { start: caret.at, end: caret.at };
  }, [caret]);

  const remember = (e: SyntheticEvent<TextControl>) => {
    const { selectionStart, selectionEnd } = e.currentTarget;
    selection.current = { start: selectionStart ?? value.length, end: selectionEnd ?? value.length };
  };
  const insert = (name: string) => {
    const at = selection.current ?? { start: value.length, end: value.length };
    const next = insertAt(value, `{{${name}}}`, at.start, at.end);
    onChange(next.value);
    setCaret({ at: next.caret });
  };
  const items: MenuItem[] = groups.flatMap((group) => [
    { type: 'label' as const, label: group.label },
    ...group.names.map((name) => ({ label: <span className="font-mono text-xs break-all">{`{{${name}}}`}</span>, onSelect: () => insert(name) })),
  ]);
  const example = `{{${groups[0]?.names[0] ?? 'date'} | ${automationsMessages.t('fallbackWord')}}}`;
  items.push({ type: 'separator' }, { type: 'label', label: <span className="block max-w-64 font-normal break-words">{t('variables.fallback', { example })}</span> });

  const shared = { ...field, value, className, onSelect: remember, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return (
    <div className={rows ? 'space-y-1' : 'flex items-center gap-1'}>
      {rows ? <Textarea {...shared} ref={(el) => void (control.current = el)} rows={rows} /> : <Input {...shared} ref={(el) => void (control.current = el)} />}
      <Menu
        align={rows ? 'start' : 'end'}
        className="max-h-80 max-w-80 overflow-y-auto scrollbar-thin"
        items={items}
        trigger={(p) =>
          rows ? (
            <Button {...p} size="sm" variant="ghost" icon={<Braces className="size-3.5" />}>
              {t('insertVariable')}
            </Button>
          ) : (
            <Button {...p} size="icon-sm" variant="ghost" aria-label={t('insertVariable')} title={t('insertVariable')}>
              <Braces className="size-3.5" />
            </Button>
          )
        }
      />
    </div>
  );
}
