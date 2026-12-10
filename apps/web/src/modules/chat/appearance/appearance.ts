import { useCallback } from 'react';
import { CHAT_APPEARANCE_VERSION, chatAppearanceOf, type ChatAppearance } from '@hive/contracts';
import { useSession } from '@/shell';
import { toast } from '@/ui';
import './appearance.css';
import { chatAppearanceMessages } from './messages';

export function useChatAppearance(): [ChatAppearance, (patch: Partial<ChatAppearance>) => void] {
  const { settings, updateSettings } = useSession();
  const appearance = chatAppearanceOf(settings);
  const set = useCallback(
    (patch: Partial<ChatAppearance>) => {
      void updateSettings({ chatAppearance: { ...chatAppearanceOf(settings), ...patch, version: CHAT_APPEARANCE_VERSION } }).catch((err: unknown) =>
        toast.error(chatAppearanceMessages.t('saveFailed'), { description: err instanceof Error ? err.message : String(err) }),
      );
    },
    [settings, updateSettings],
  );
  return [appearance, set];
}

export const CHAT_COLUMN = 'mx-auto w-full max-w-[46rem]';

export function chatFrameProps(a: ChatAppearance): Record<`data-chat-${string}`, string> & { className: string } {
  return {
    className: 'chat-frame',
    'data-chat-layout': a.layout,
    'data-chat-text': a.textSize,
    'data-chat-density': a.density,
    'data-chat-wallpaper': a.wallpaper,
  };
}
