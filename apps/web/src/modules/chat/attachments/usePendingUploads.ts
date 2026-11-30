import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Attachment, Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { checkFiles, DEFAULT_UPLOAD_LIMITS, type UploadLimits } from './files';
import { uploadAttachment } from './upload';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

export interface PendingUpload {
  key: string;
  file: File;
  name: string;
  size: number;
  mimeType: string;
  /** local preview of images (object URL) */
  previewUrl: string | null;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
  attachment?: Attachment;
}

/** finished uploads kept per conversation draft when the composer unmounts (channel switch) */
const KEPT = new Map<string, PendingUpload[]>();

let seq = 0;
const isImage = (f: File) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(f.type);

export function useUploadLimits(): UploadLimits {
  const { data } = useQuery({ queryKey: chatKeys.attachmentConfig(), queryFn: chatApi.attachmentConfig, staleTime: 10 * 60_000, retry: false });
  return data ?? DEFAULT_UPLOAD_LIMITS;
}

/**
 * Files attached in the composer: uploads start immediately (with progress), can be removed
 * (aborted / discarded on the server), and `ready` lists what the next message will carry.
 */
export function usePendingUploads(channelId: Id, draftKey: string | null) {
  const { org } = useSession();
  const limits = useUploadLimits();
  const [items, setItems] = useState<PendingUpload[]>(() => restore(draftKey));
  const aborts = useRef(new Map<string, AbortController>());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const patch = useCallback((key: string, p: Partial<PendingUpload>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i))), []);

  const add = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const current = itemsRef.current.filter((i) => i.status !== 'error').length;
      const { accepted, rejected } = checkFiles(files, limits, current);
      for (const r of rejected) toast.error(tr('notAdded', { name: r.name }), { description: r.reason });
      const fresh: PendingUpload[] = accepted.map((file) => ({
        key: `u${++seq}`,
        file,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        previewUrl: isImage(file) ? URL.createObjectURL(file) : null,
        progress: 0,
        status: 'uploading',
      }));
      if (!fresh.length) return;
      setItems((list) => [...list, ...fresh]);
      for (const item of fresh) {
        const ctrl = new AbortController();
        aborts.current.set(item.key, ctrl);
        uploadAttachment(item.file, { channelId, orgId: org.id, signal: ctrl.signal, onProgress: (progress) => patch(item.key, { progress }) })
          .then((attachment) => patch(item.key, { status: 'done', progress: 1, attachment }))
          .catch((err: Error) => {
            if (err.name === 'AbortError') return;
            patch(item.key, { status: 'error', error: err.message });
          })
          .finally(() => aborts.current.delete(item.key));
      }
    },
    [channelId, limits, org.id, patch],
  );

  const remove = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item) return;
    aborts.current.get(key)?.abort();
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    if (item.attachment) void chatApi.discardAttachment(item.attachment.id).catch(() => {});
    setItems((list) => list.filter((i) => i.key !== key));
  }, []);

  /** after the message was sent: forget (not discard) the uploads */
  const clear = useCallback(() => {
    for (const i of itemsRef.current) if (i.previewUrl) URL.revokeObjectURL(i.previewUrl);
    setItems([]);
    if (draftKey) KEPT.delete(draftKey);
  }, [draftKey]);

  // keep finished uploads for this draft; abort unfinished ones
  useEffect(
    () => () => {
      for (const c of aborts.current.values()) c.abort();
      const done = itemsRef.current.filter((i) => i.status === 'done');
      for (const i of itemsRef.current) if (i.previewUrl) URL.revokeObjectURL(i.previewUrl);
      if (draftKey) {
        if (done.length)
          KEPT.set(
            draftKey,
            done.map((i) => ({ ...i, previewUrl: null })),
          );
        else KEPT.delete(draftKey);
      }
    },
    [draftKey],
  );

  const ready = useMemo(() => items.flatMap((i) => (i.status === 'done' && i.attachment ? [i.attachment] : [])), [items]);
  const uploading = items.some((i) => i.status === 'uploading');
  return { items, add, remove, clear, ready, uploading, limits };
}

function restore(draftKey: string | null): PendingUpload[] {
  const kept = draftKey ? KEPT.get(draftKey) : undefined;
  if (!kept) return [];
  return kept.map((i) => ({ ...i, previewUrl: isImage(i.file) ? URL.createObjectURL(i.file) : null }));
}
