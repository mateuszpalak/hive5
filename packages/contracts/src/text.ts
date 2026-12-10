export const CLIP_ELLIPSIS = '…';

export interface ClipTextOptions {
  readonly collapseWhitespace?: boolean;
  readonly trim?: boolean;
  readonly trimEndBeforeEllipsis?: boolean;
  readonly ellipsisAfterMax?: boolean;
}

export function clipText(text: string, max: number, options: ClipTextOptions = {}): string {
  const collapsed = options.collapseWhitespace ? text.replace(/\s+/g, ' ') : text;
  const s = options.trim ? collapsed.trim() : collapsed;
  if (s.length <= max) return s;
  const cut = s.slice(0, options.ellipsisAfterMax ? max : max - 1);
  const head = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return `${options.trimEndBeforeEllipsis ? head.trimEnd() : head}${CLIP_ELLIPSIS}`;
}
