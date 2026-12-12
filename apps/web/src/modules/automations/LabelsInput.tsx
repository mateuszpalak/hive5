import { useEffect, useState } from 'react';
import { Input } from '@/ui';

export function LabelsInput({ value, onChange, ...rest }: { value: string[]; onChange: (v: string[]) => void; id?: string }) {
  const [text, setText] = useState(value.join(', '));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-sync only when the labels change, not on every new array
  useEffect(() => setText(value.join(', ')), [value.join(',')]);
  return (
    <Input
      {...rest}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() =>
        onChange(
          text
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
      }
      placeholder="bug, sentry"
    />
  );
}
