const MENTION = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

/**
 * Markdown (and chat mention markup) → one line of plain text for previews: search results,
 * snippets, quotes. Works on fragments too (a search headline may cut a `**bold**` in half), so
 * stray emphasis markers are dropped rather than matched in pairs.
 */
export function markdownToPlain(text: string): string {
  return text
    .replace(/<\/?mark>/g, '')
    .replace(MENTION, '@$1')
    .replace(/```[^\n]*\n?/g, ' ') // code fences
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → text
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '') // headings, quotes, list markers
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ') // horizontal rules
    .replace(/\*{1,3}|~~|`+/g, '') // emphasis / strike / code markers
    .replace(/(^|[^\p{L}\p{N}])_{1,3}(?=\S)|(?<=\S)_{1,3}(?=[^\p{L}\p{N}]|$)/gu, '$1') // _emphasis_ (not snake_case)
    .replace(/\s+/g, ' ')
    .trim();
}
