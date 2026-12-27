import type { ReactNode } from 'react';
import { isHttpUrl } from '@hive/contracts';

export interface ExternalAnchorProps {
  href: string;
  className?: string;
  children: ReactNode;
}

export function ExternalAnchor({ href, className, children }: ExternalAnchorProps) {
  if (!isHttpUrl(href)) return <span className={className}>{children}</span>;
  return (
    <a href={href} title={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}
