import { Fragment, type ReactNode } from 'react';
import { useLocale } from './locale';

/**
 * Re-mounts the app when the language changes, so every string (also ones computed with `t()`
 * outside a hook, in memoised components or in static definitions read at render) follows it
 * without a restart. Server data stays in the query cache; only local UI state resets.
 */
export function LocaleRoot({ children }: { children: ReactNode }) {
  const locale = useLocale();
  return <Fragment key={locale}>{children}</Fragment>;
}
