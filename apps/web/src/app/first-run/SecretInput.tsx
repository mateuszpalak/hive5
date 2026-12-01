import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Input } from '@/ui';
import { firstRunMessages } from './messages';

/** A password-style input with a show / hide toggle (passwords, setup tokens). */
export function SecretInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const { t } = firstRunMessages.useT();
  const [shown, setShown] = useState(false);
  return (
    <div className="flex gap-2">
      <Input {...props} type={shown ? 'text' : 'password'} className="min-w-0 flex-1" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <Button variant="ghost" size="icon" aria-label={shown ? t('token.hide') : t('token.show')} aria-pressed={shown} onClick={() => setShown((v) => !v)}>
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </Button>
    </div>
  );
}
