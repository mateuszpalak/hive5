import { useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react';
import { filesFromDataTransfer, hasFiles } from '../../attachments/files';

export function useComposerFiles({ enabled, add, ref }: { enabled: boolean; add: (files: File[]) => void; ref: RefObject<HTMLTextAreaElement | null> }) {
  const [dragging, setDragging] = useState(false);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!enabled) return;
    const pasted = filesFromDataTransfer(e.clipboardData);
    if (!pasted.length || e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    add(pasted);
  };
  const onDragOver = (e: DragEvent) => {
    if (!enabled || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!enabled || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    add(filesFromDataTransfer(e.dataTransfer));
    ref.current?.focus();
  };
  const onDragLeave = (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false);
  return { dragging, onPaste, zone: { onDragOver, onDragEnter: onDragOver, onDragLeave, onDrop } };
}
