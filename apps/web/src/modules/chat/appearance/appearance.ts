import { useCallback } from 'react';
import { chatAppearanceOf, type ChatAppearance } from '@hive/contracts';
import { useSession } from '@/shell';
import { toast } from '@/ui';
import './appearance.css';
import { chatAppearanceMessages } from './messages';

/**
 * W5: the person's chat look (Settings → Appearance). Changes apply at once (the session updates
 * optimistically) and sync to the person's other devices through `user.settings.changed`.
 */
export function useChatAppearance(): [ChatAppearance, (patch: Partial<ChatAppearance>) => void] {
  const { settings, updateSettings } = useSession();
  const appearance = chatAppearanceOf(settings);
  const set = useCallback(
    (patch: Partial<ChatAppearance>) => {
      // a nested object is replaced as a whole on the server, so send every field
      void updateSettings({ chatAppearance: { ...chatAppearanceOf(settings), ...patch } }).catch((err: unknown) =>
        toast.error(chatAppearanceMessages.t('saveFailed'), { description: err instanceof Error ? err.message : String(err) }),
      );
    },
    [settings, updateSettings],
  );
  return [appearance, set];
}

/**
 * Attributes of the box that holds the messages: appearance.css reads them (layout, text size,
 * density) and the wallpaper is painted on the box itself, so it stays put while messages scroll.
 */
export function chatFrameProps(a: ChatAppearance): Record<`data-chat-${string}`, string> & { className: string } {
  return {
    className: 'chat-frame',
    'data-chat-layout': a.layout,
    'data-chat-text': a.textSize,
    'data-chat-density': a.density,
    'data-chat-wallpaper': a.wallpaper,
  };
}
