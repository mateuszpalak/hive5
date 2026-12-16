import { useEffect, useState, type DragEvent, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Id } from '@hive/contracts';
import { toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { filesFromDataTransfer, hasFiles } from '../attachments/files';
import type { ComposerHandle } from '../components/Composer';
import { chatViewMessages } from '../view.messages';
import { errorMessage } from '@hive/contracts';

const { t } = chatViewMessages;

export type HandoffDraft = { prompt: string; agentId: Id | null };

export function useChannelDialogs(channelId: Id) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState<boolean | 'add'>(false);
  const [leavingDm, setLeavingDm] = useState(false);
  useEffect(() => {
    setDetailsOpen(false);
    setMembersOpen(false);
    setLeavingDm(false);
  }, [channelId]);
  const [handoff, setHandoff] = useState<HandoffDraft | null>(null);
  const [searching, setSearching] = useState(false);
  return { detailsOpen, setDetailsOpen, membersOpen, setMembersOpen, leavingDm, setLeavingDm, handoff, setHandoff, searching, setSearching };
}

export type ChannelDialogsState = ReturnType<typeof useChannelDialogs>;

export function useChannelMembership(orgId: Id, channelId: Id) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: chatKeys.channels(orgId) });
    void qc.invalidateQueries({ queryKey: chatKeys.channel(channelId) });
  };
  const restore = useMutation({
    mutationFn: () => chatApi.updateChannel(channelId, { archived: false }),
    onSuccess: (c) => {
      refresh();
      toast.success(t('restored', { name: c.name }));
    },
    onError: (err) => toast.error(t('restoreFailed'), { description: errorMessage(err) }),
  });
  const join = useMutation({
    mutationFn: () => chatApi.join(channelId),
    onSuccess: () => refresh(),
    onError: (err) => toast.error(t('joinFailed'), { description: errorMessage(err) }),
  });
  return { restore, join };
}

export function useDropZone(enabled: boolean, composerRef: RefObject<ComposerHandle | null>) {
  const [dropping, setDropping] = useState(false);
  const zone = enabled
    ? {
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!dropping) setDropping(true);
        },
        onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false),
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e.dataTransfer)) return;
          e.preventDefault();
          setDropping(false);
          composerRef.current?.addFiles(filesFromDataTransfer(e.dataTransfer));
          composerRef.current?.focus();
        },
      }
    : {};
  return { dropping, zone };
}
