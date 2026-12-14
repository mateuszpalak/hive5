import type { ReactNode } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';
import { EmptyState } from './EmptyState';
import { uiMessages } from './messages';

export function errorDetail(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const status = 'status' in error && typeof error.status === 'number' ? error.status : null;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  const parts = [status, code].filter((p) => p !== null && p !== '');
  return parts.length ? parts.join(' · ') : null;
}

export interface ErrorStateProps {
  title: ReactNode;
  description?: ReactNode;
  error?: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  secondary?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

export function ErrorState({ title, description, error, onRetry, retrying, secondary, size = 'md', className }: ErrorStateProps) {
  const { t } = uiMessages;
  const fallback = error instanceof Error && error.message ? error.message : t('error.nothingLost');
  return (
    <div role="alert" className={cn('flex flex-col', className)}>
      <EmptyState
        className="flex-1"
        tone="danger"
        size={size}
        icon={<TriangleAlert />}
        title={title}
        description={description ?? fallback}
        detail={errorDetail(error)}
        action={
          (onRetry || secondary) && (
            <>
              {onRetry && (
                <Button variant="neutral" icon={<RotateCw className="size-3.5" />} loading={retrying} onClick={onRetry}>
                  {t('error.retry')}
                </Button>
              )}
              {secondary}
            </>
          )
        }
      />
    </div>
  );
}
