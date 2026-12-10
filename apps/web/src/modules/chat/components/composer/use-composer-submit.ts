import { useState } from 'react';
import type { Attachment } from '@hive/contracts';
import { composerOptions, composerTokens, hasComposerOptions, withTokens, type ComposerOptions, type ComposerToken } from '@/shell';
import { toMarkup, type PickedMention } from '../../mentions';
import { parseSlash, type SlashCommand } from '../../slash';
import { DRAFTS } from './use-composer-text';
import type { ComposerProps, SubmitResult } from '../Composer';

type Uploads = { ready: Attachment[]; uploading: boolean; clear: () => void };

export interface ComposerSubmitInput {
  text: string;
  setText: (text: string) => void;
  picked: PickedMention[];
  setPicked: (picked: PickedMention[]) => void;
  draftKey: string | null;
  tokens: readonly ComposerToken[];
  uploads: Uploads;
  withFiles: boolean;
  editing: boolean;
  disabled: boolean | undefined;
  commands: SlashCommand[] | undefined;
  stop: ComposerProps['stop'];
  onSubmit: (body: string, attachments: Attachment[], options?: ComposerOptions) => SubmitResult | Promise<SubmitResult>;
}

export function useComposerSubmit({ text, setText, picked, setPicked, draftKey, tokens, uploads, withFiles, editing, disabled, commands, stop, onSubmit }: ComposerSubmitInput) {
  const [sending, setSending] = useState(false);

  const runCommand = async (c: SlashCommand, rest: string) => {
    const body = toMarkup(rest, picked);
    const keep = (await c.run?.({ text: rest, body, mentions: picked.filter((m) => body.includes(`(${m.kind}:${m.id})`)) })) === false;
    if (!keep) {
      setText('');
      setPicked([]);
      if (draftKey) DRAFTS.delete(draftKey);
    }
  };

  const files = withFiles ? uploads.ready : [];
  const canSend = (!!text.trim() || files.length > 0 || tokens.length > 0) && !(withFiles && uploads.uploading) && !disabled;
  const stopping = !!stop && !editing && !disabled && !text.trim() && files.length === 0 && tokens.length === 0 && !(withFiles && uploads.uploading);

  const submit = async () => {
    const trimmed = text.trim();
    if (!canSend || sending) return;
    const slash = commands?.length && !editing && files.length === 0 && tokens.length === 0 ? parseSlash(trimmed, commands) : null;
    if (slash) {
      setSending(true);
      try {
        await runCommand(slash.command, slash.rest);
      } finally {
        setSending(false);
      }
      return;
    }
    const sent = [...tokens];
    const body = withTokens(toMarkup(trimmed, picked), sent);
    setSending(true);
    try {
      const options = draftKey ? composerOptions.get(draftKey) : null;
      const result = await (hasComposerOptions(options) ? onSubmit(body, files, options) : onSubmit(body, files));
      const keep = result === false;
      if (!keep && !editing) {
        setText('');
        setPicked([]);
        if (draftKey) {
          DRAFTS.delete(draftKey);
          composerOptions.clear(draftKey);
          for (const t of sent) composerTokens.remove(draftKey, t.id);
        }
        uploads.clear();
        if (result && typeof result === 'object') for (const t of sent) void t.onSent?.(result.messageId);
      }
    } finally {
      setSending(false);
    }
  };

  return { sending, canSend, stopping, runCommand, submit };
}
