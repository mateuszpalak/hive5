import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Input, type ControlSize } from '@/ui';
import { firstRunMessages } from './messages';

const EYE =
  'absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-sm text-muted transition-colors hover:text-ink focus-visible:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50 motion-reduce:transition-none pointer-coarse:w-touch';

export function SecretInput({ controlSize = 'xl', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { controlSize?: ControlSize }) {
  const { t } = firstRunMessages.useT();
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input {...props} controlSize={controlSize} type={shown ? 'text' : 'password'} className="pr-10 pointer-coarse:pr-12" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <button type="button" aria-label={shown ? t('token.hide') : t('token.show')} aria-pressed={shown} disabled={props.disabled} onClick={() => setShown((v) => !v)} className={EYE}>
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
