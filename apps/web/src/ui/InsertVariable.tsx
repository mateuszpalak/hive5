import { useRef, type ReactNode, type FocusEvent } from 'react';
import { Braces } from 'lucide-react';
import { Button } from './Button';
import { Menu } from './Menu';
import { uiMessages } from './messages';

const { t } = uiMessages;

type TextField = HTMLInputElement | HTMLTextAreaElement;

export interface VariableTarget {
  onFocus: (event: FocusEvent<TextField>) => void;
  insert: (token: string) => void;
}

function appended(value: string, token: string): string {
  return value && !/\s$/.test(value) ? `${value} ${token}` : `${value}${token}`;
}

export function useVariableTarget(value: string, onChange: (value: string) => void): VariableTarget {
  const visited = useRef<TextField | null>(null);
  return {
    onFocus: ({ currentTarget }) => {
      visited.current = currentTarget;
    },
    insert: (token) => {
      const field = visited.current;
      if (!field) {
        onChange(appended(value, token));
        return;
      }
      const start = field.selectionStart ?? value.length;
      const caret = start + token.length;
      onChange(value.slice(0, start) + token + value.slice(field.selectionEnd ?? start));
      requestAnimationFrame(() => {
        field.focus();
        field.setSelectionRange(caret, caret);
      });
    },
  };
}

export interface VariableGroup {
  label?: string;
  names: string[];
}

export interface InsertVariableProps {
  groups: VariableGroup[];
  onInsert: (token: string) => void;
  hint?: ReactNode;
  fieldName?: string;
  iconOnly?: boolean;
}

export function InsertVariable({ groups, onInsert, hint, fieldName, iconOnly = false }: InsertVariableProps) {
  if (groups.every((group) => group.names.length === 0)) return null;
  const text = t('variable.insert');
  const name = fieldName ? `${text}: ${fieldName}` : text;
  return (
    <Menu
      align="end"
      className="max-h-80 max-w-[min(22rem,calc(100vw-1rem))] overflow-y-auto scrollbar-thin"
      items={[
        ...(hint ? [{ type: 'label' as const, label: <span className="block font-normal break-words">{hint}</span> }, { type: 'separator' as const }] : []),
        ...groups.flatMap((group) => [
          ...(group.label ? [{ type: 'label' as const, label: group.label }] : []),
          ...group.names.map((name) => {
            const token = `{{${name}}}`;
            return { label: <span className="font-mono text-xs break-all">{token}</span>, onSelect: () => onInsert(token) };
          }),
        ]),
      ]}
      trigger={(p) => (
        <Button
          {...p}
          ref={p.ref as never}
          variant="ghost"
          size={iconOnly ? 'icon-sm' : 'sm'}
          icon={iconOnly ? undefined : <Braces className="size-3.5" />}
          aria-label={name}
          title={iconOnly ? name : undefined}
        >
          {iconOnly ? <Braces className="size-3.5" /> : text}
        </Button>
      )}
    />
  );
}
