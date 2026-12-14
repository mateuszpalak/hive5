import type { CanvasDocument } from '@hive/contracts';
import { threeWayMerge } from './merge';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export interface Draft {
  title: string;
  body: string;
  baseRevision: number;
  baseTitle: string;
  baseBody: string;
}

export function draftFrom(canvas: CanvasDocument): Draft {
  return { title: canvas.title, body: canvas.body, baseRevision: canvas.revision, baseTitle: canvas.title, baseBody: canvas.body };
}

export function isDirty(d: Draft): boolean {
  return d.title !== d.baseTitle || d.body.replace(/\s+$/, '') !== d.baseBody.replace(/\s+$/, '');
}

export function mergeDraft(d: Draft, current: CanvasDocument): { draft: Draft; conflicts: number } {
  const merged = threeWayMerge(d.baseBody, d.body, current.body, { mine: t('merge.yours'), theirs: t('merge.revision', { revision: current.revision }) });
  const title = d.title !== d.baseTitle ? d.title : current.title;
  return { draft: { title, body: merged.text, baseRevision: current.revision, baseTitle: current.title, baseBody: current.body }, conflicts: merged.conflicts };
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

export function draftBytes(d: Draft): number {
  return byteLength(d.body) + byteLength(d.title);
}
