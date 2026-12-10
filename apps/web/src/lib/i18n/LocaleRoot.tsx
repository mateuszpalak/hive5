import { Fragment, type ReactNode } from 'react';
import { useLocale } from './locale';

export function LocaleRoot({ children }: { children: ReactNode }) {
  const locale = useLocale();
  return <Fragment key={locale}>{children}</Fragment>;
}
