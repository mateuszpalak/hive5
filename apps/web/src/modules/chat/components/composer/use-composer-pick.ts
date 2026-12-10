import type { Dispatch, RefObject, SetStateAction } from 'react';
import { insertMention, type MentionCandidate, type PickedMention } from '../../mentions';
import type { SlashCommand } from '../../slash';

export interface ComposerPickInput {
  ref: RefObject<HTMLTextAreaElement | null>;
  text: string;
  caret: number;
  setText: (text: string) => void;
  setCaret: (caret: number) => void;
  setPicked: Dispatch<SetStateAction<PickedMention[]>>;
  runCommand: (c: SlashCommand, rest: string) => Promise<void>;
}

export function useComposerPick({ ref, text, caret, setText, setCaret, setPicked, runCommand }: ComposerPickInput) {
  const choose = (c: MentionCandidate) => {
    const el = ref.current;
    const res = insertMention(text, el?.selectionStart ?? caret, c);
    if (!res) return;
    setText(res.text);
    const kind = c.kind;
    if (kind !== 'remote') setPicked((p) => (p.some((x) => x.id === c.id && x.kind === kind) ? p : [...p, { kind, id: c.id, name: c.name }]));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(res.caret, res.caret);
      setCaret(res.caret);
    });
  };

  const placeCaret = (el: HTMLTextAreaElement | null, at: number) => {
    setCaret(at);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  };

  const chooseCommand = (c: SlashCommand) => {
    const el = ref.current;
    const rest = text.replace(/^\/\S*\s?/, '');
    if (c.insert) {
      const next = `${c.insert.text}${rest}`;
      setText(next);
      const m = c.insert.mention;
      if (m) setPicked((p) => (p.some((x) => x.id === m.id && x.kind === m.kind) ? p : [...p, m]));
      placeCaret(el, c.insert.text.length);
      return;
    }
    if (c.instant) {
      setText(rest);
      void runCommand(c, rest);
      placeCaret(el, 0);
      return;
    }
    const head = `/${c.name} `;
    setText(`${head}${rest}`);
    placeCaret(el, head.length + rest.length);
  };

  return { choose, chooseCommand };
}
