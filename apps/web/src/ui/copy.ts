import { useEffect, useRef, useState } from 'react';
import { copyText } from '@/lib/clipboard';
import { uiMessages } from './messages';
import { toast } from './Toast';

const COPIED_MS = 1500;

export interface CopyFeedback {
  copied?: string;
  copiedDescription?: string;
  failedDescription?: string;
}

export async function copyWithToast(text: string, { copied, copiedDescription, failedDescription }: CopyFeedback = {}): Promise<boolean> {
  const ok = await copyText(text);
  if (!ok) toast.error(uiMessages.t('copy.failed'), failedDescription ? { description: failedDescription } : {});
  else if (copied) toast.success(copied, copiedDescription ? { description: copiedDescription } : {});
  return ok;
}

export function useCopy(copiedMs = COPIED_MS): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (text: string) => {
    if (!(await copyWithToast(text))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), copiedMs);
  };
  return { copied, copy };
}
