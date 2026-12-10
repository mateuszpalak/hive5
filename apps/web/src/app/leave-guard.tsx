import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { ConfirmDialog } from '@/ui';
import { uiMessages } from '@/ui/messages';

export interface LeaveGuard {
  allowLeave: () => void;
  dialog: ReactNode;
}

export function useLeaveGuard(dirty: boolean): LeaveGuard {
  const state = useRef({ dirty, leaving: false });
  useLayoutEffect(() => {
    state.current.dirty = dirty;
  });
  const shouldBlock = useCallback(() => state.current.dirty && !state.current.leaving, []);
  const blocker = useBlocker({ shouldBlockFn: shouldBlock, enableBeforeUnload: shouldBlock, withResolver: true });
  const allowLeave = useCallback(() => {
    state.current.leaving = true;
  }, []);
  const dialog = (
    <ConfirmDialog
      open={blocker.status === 'blocked'}
      onClose={() => blocker.reset?.()}
      title={uiMessages.t('form.leaveTitle')}
      description={uiMessages.t('form.leaveDescription')}
      confirmLabel={uiMessages.t('form.leave')}
      danger
      onConfirm={() => blocker.proceed?.()}
    />
  );
  return { allowLeave, dialog };
}
