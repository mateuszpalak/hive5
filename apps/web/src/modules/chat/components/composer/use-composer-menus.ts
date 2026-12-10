import { useEffect, useState } from 'react';
import { activeMentionQuery, filterCandidates, type MentionCandidate } from '../../mentions';
import { activeSlashQuery, filterCommands, type SlashCommand } from '../../slash';

export function useComposerMenus({
  text,
  caret,
  commands,
  editing,
  disabled,
  candidates,
}: {
  text: string;
  caret: number;
  commands: SlashCommand[] | undefined;
  editing: boolean;
  disabled: boolean | undefined;
  candidates: MentionCandidate[];
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const slashQuery = commands?.length && !editing ? activeSlashQuery(text, caret) : null;
  const slashOpen = slashQuery !== null && dismissedAt !== -1 && !disabled;
  const slashOptions: SlashCommand[] = slashOpen ? filterCommands(commands!, slashQuery) : [];
  const query = slashQuery !== null ? null : activeMentionQuery(text, caret);
  const open = !!query && dismissedAt !== query.start && !disabled;
  const options: MentionCandidate[] = open ? filterCandidates(candidates, query.query) : [];

  useEffect(() => setActiveIdx(0), [query?.query, slashQuery]);

  const onTextChange = (value: string, selectionStart: number | null) =>
    setDismissedAt((d) => (d === -1 ? (value.startsWith('/') ? d : null) : d !== null && activeMentionQuery(value, selectionStart ?? 0)?.start === d ? d : null));

  return { activeIdx, setActiveIdx, setDismissedAt, slashOpen, slashOptions, query, open, options, onTextChange };
}

export type ComposerMenus = ReturnType<typeof useComposerMenus>;
