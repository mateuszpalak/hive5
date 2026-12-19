import { useId, useImperativeHandle, type ReactNode, type Ref } from 'react';
import type { Attachment, Id } from '@hive/contracts';
import { composerTokens, useComposerTokens, type ComposerOptions } from '@/shell';
import { ComposerFrame, composerTextareaClass } from '@/ui';
import { useMentionCandidates } from '../hooks';
import { PendingAttachments } from '../attachments/PendingAttachments';
import { usePendingUploads } from '../attachments/usePendingUploads';
import type { PickedMention } from '../mentions';
import type { SlashCommand } from '../slash';
import { AttachMenu } from './AttachMenu';
import { ComposerHints } from './ComposerHints';
import { SlashMenu } from './SlashMenu';
import { chatComponentMessages } from './messages';
import { composerKeyHandler } from './composer/composer-keys';
import { MentionList } from './composer/MentionList';
import { SendControls } from './composer/SendControls';
import { TokenChips } from './composer/TokenChips';
import { useComposerFiles } from './composer/use-composer-files';
import { useComposerMenus } from './composer/use-composer-menus';
import { useComposerPick } from './composer/use-composer-pick';
import { useComposerSubmit } from './composer/use-composer-submit';
import { composerDraftKey, useComposerAutoFocus, useComposerText, useTypingSignal } from './composer/use-composer-text';

const { t: tr } = chatComponentMessages;

export interface ComposerProps {
  channelId: Id;
  threadId?: Id | null;
  conversationId?: Id | null;
  placeholder?: string;
  disabled?: boolean;
  initial?: { text: string; mentions: PickedMention[] };
  onCancel?: () => void;
  onSubmit: (body: string, attachments: Attachment[], options?: ComposerOptions) => SubmitResult | Promise<SubmitResult>;
  autoFocus?: boolean;
  submitLabel?: string;
  compact?: boolean;
  ref?: Ref<ComposerHandle>;
  commands?: SlashCommand[];
  stop?: { title: string; onStop: () => void } | null;
  tools?: ReactNode;
  toolsAtStart?: boolean;
}

export interface ComposerHandle {
  addFiles(files: File[]): void;
  focus(): void;
}

export type SubmitResult = void | boolean | { messageId: Id };

export function Composer({
  channelId,
  threadId = null,
  conversationId = null,
  placeholder,
  disabled,
  initial,
  onCancel,
  onSubmit,
  autoFocus,
  submitLabel,
  compact,
  ref: handleRef,
  commands,
  stop,
  tools,
  toolsAtStart = false,
}: ComposerProps) {
  const editing = !!initial;
  const draftKey = composerDraftKey(channelId, threadId, conversationId, initial);
  const tokens = useComposerTokens(draftKey);
  const { text, setText, picked, setPicked, caret, setCaret, ref } = useComposerText(draftKey, initial);
  const candidates = useMentionCandidates();
  const withFiles = !initial;
  const uploads = usePendingUploads(channelId, draftKey);
  const files = useComposerFiles({ enabled: withFiles && !disabled, add: uploads.add, ref });
  const hintId = useId();
  const layout = compact || initial ? 'row' : 'bar';

  // eslint-disable-next-line react-hooks/exhaustive-deps -- uploads.add is the stable part of the uploads object
  useImperativeHandle(handleRef, () => ({ addFiles: (files) => withFiles && !disabled && uploads.add(files), focus: () => ref.current?.focus() }), [withFiles, disabled, uploads.add]);
  useComposerAutoFocus(ref, autoFocus, channelId, threadId, conversationId);

  const menus = useComposerMenus({ text, caret, commands, editing, disabled, candidates });
  const { sending, canSend, stopping, runCommand, submit } = useComposerSubmit({ text, setText, picked, setPicked, draftKey, tokens, uploads, withFiles, editing, disabled, commands, stop, onSubmit });
  const { choose, chooseCommand } = useComposerPick({ ref, text, caret, setText, setCaret, setPicked, runCommand });
  const onKeyDown = composerKeyHandler({ menus, choose, chooseCommand, onCancel, draftKey, stopping, onStop: stop?.onStop, submit });
  const signalTyping = useTypingSignal(channelId, threadId, editing);
  const { slashOpen, slashOptions, activeIdx, setActiveIdx } = menus;

  const field = (
    <textarea
      ref={ref}
      value={text}
      rows={1}
      disabled={disabled}
      placeholder={placeholder ?? tr('composer.placeholder')}
      aria-label={placeholder ?? tr('composer.field')}
      {...(compact ? {} : { 'aria-describedby': hintId })}
      {...(slashOpen && slashOptions.length ? { 'aria-controls': 'composer-slash-menu', 'aria-activedescendant': `composer-slash-${activeIdx}` } : {})}
      onChange={(e) => {
        setText(e.target.value);
        setCaret(e.target.selectionStart ?? e.target.value.length);
        menus.onTextChange(e.target.value, e.target.selectionStart);
        signalTyping();
      }}
      onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
      onKeyDown={onKeyDown}
      onPaste={files.onPaste}
      className={composerTextareaClass(layout)}
    />
  );

  return (
    <div className="relative" {...files.zone}>
      {slashOpen && slashOptions.length > 0 && <SlashMenu options={slashOptions} activeIdx={activeIdx} onHover={setActiveIdx} onChoose={chooseCommand} />}
      {menus.open && menus.options.length > 0 && <MentionList options={menus.options} activeIdx={activeIdx} onHover={setActiveIdx} onChoose={choose} />}
      <ComposerFrame
        layout={layout}
        disabled={disabled}
        highlight={files.dragging}
        above={
          <>
            {withFiles && <PendingAttachments items={uploads.items} onRemove={uploads.remove} />}
            {draftKey && tokens.length > 0 && (
              <TokenChips
                tokens={tokens}
                onRemove={(t) => {
                  composerTokens.remove(draftKey, t.id);
                  t.onRemove?.();
                  ref.current?.focus();
                }}
              />
            )}
          </>
        }
        start={
          (withFiles || (toolsAtStart && tools)) && (
            <>
              {withFiles && <AttachMenu disabled={disabled} onFiles={uploads.add} hints={<ComposerHints commands={!!commands?.length} files />} />}
              {toolsAtStart && tools}
            </>
          )
        }
        tools={toolsAtStart ? undefined : tools}
        field={field}
        send={
          <SendControls
            editing={editing}
            stopping={stopping}
            stop={stop}
            canSend={canSend}
            sending={sending}
            empty={!text.trim()}
            waitingForFiles={withFiles && uploads.uploading}
            submitLabel={submitLabel}
            onCancel={onCancel}
            onSubmit={() => void submit()}
          />
        }
      />
      {files.dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl border-2 border-dashed border-accent bg-surface/80 text-sm font-medium text-fg">
          {tr('composer.drop')}
        </div>
      )}
      {!compact && (
        <p id={hintId} className="sr-only">
          {tr('composer.hintSpoken')}
        </p>
      )}
    </div>
  );
}
