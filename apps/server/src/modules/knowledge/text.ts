/** Pure text helpers of the knowledge module (tags, links, search queries, excerpts). */

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

/** "#Backend API " → "backend-api"; deduplicated, at most MAX_TAGS. */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\p{L}\p{N}_./:-]/gu, '')
      .slice(0, MAX_TAG_LENGTH);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LINK_PATTERNS = [
  // markdown links to the app: [x](/knowledge/doc/<id>) or absolute https://host/knowledge/doc/<id>
  new RegExp(`\\]\\((?:[a-z]+://[^)\\s]*?)?/knowledge/doc/(${UUID})(?:[?#][^)]*)?\\)`, 'gi'),
  // wiki links: [[<id>]] or [[<id>|label]]
  new RegExp(`\\[\\[(${UUID})(?:\\|[^\\]]*)?\\]\\]`, 'gi'),
];

/** Document ids referenced from a markdown body (deduplicated, lower-case, in order). */
export function extractDocLinks(body: string): string[] {
  const found: { id: string; at: number }[] = [];
  for (const re of LINK_PATTERNS) {
    for (const m of body.matchAll(re)) found.push({ id: m[1]!.toLowerCase(), at: m.index ?? 0 });
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => f.id))];
}

/** Merge explicit links with links found in the body, drop self-links. */
export function mergeLinks(explicit: readonly string[] | undefined, body: string, selfId?: string): string[] {
  const ids = [...(explicit ?? []).map((s) => s.toLowerCase()), ...extractDocLinks(body)];
  return [...new Set(ids)].filter((id) => id !== selfId);
}

/**
 * Prefix tsquery for search-as-you-type: "arch dec" → "arch:* & dec:*".
 * Only letters/digits survive, so the result is always valid `to_tsquery` input. Null when empty.
 */
export function prefixTsQuery(query: string, maxTerms = 8): string | null {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0)
    .slice(0, maxTerms);
  if (terms.length === 0) return null;
  return terms.map((t) => `${t}:*`).join(' & ');
}

/** Strip markdown syntax to readable plain text. */
export function markdownToText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain-text excerpt of a markdown body. */
export function excerpt(body: string, max = 200): string {
  const text = markdownToText(body);
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Private-use markers used as ts_headline StartSel/StopSel (never present in real text). */
export const HL_START = '\uE000';
export const HL_STOP = '\uE001';
export const HEADLINE_OPTIONS = `MaxFragments=2, MinWords=6, MaxWords=28, FragmentDelimiter=" … ", StartSel=${HL_START}, StopSel=${HL_STOP}`;

/**
 * ts_headline output (markdown with private markers) → plain text where hits are wrapped in
 * `**…**` (the markdown itself is stripped, so `**` only ever marks hits).
 */
export function cleanSnippet(headline: string): string {
  return markdownToText(headline)
    .replace(/\uE000/g, '**')
    .replace(/\uE001/g, '**')
    .replace(/\*\*\*\*/g, '')
    .trim();
}

export interface GuidelineSection {
  title: string;
  body: string;
}

/**
 * Merge guidelines into one markdown block for agent instructions:
 * org-wide guidelines first, then project rules (which take precedence).
 */
export function renderGuidelines(input: { org: GuidelineSection[]; project: GuidelineSection[]; projectName?: string | null }): string {
  const parts: string[] = [];
  const section = (heading: string, docs: GuidelineSection[]) => {
    if (docs.length === 0) return;
    parts.push(`# ${heading}`);
    for (const d of docs) parts.push(`## ${d.title.trim()}\n\n${shiftHeadings(d.body.trim())}`);
  };
  section('Organization guidelines', input.org);
  section(input.projectName ? `Guidelines of the project "${input.projectName}"` : 'Project guidelines', input.project);
  if (input.org.length > 0 && input.project.length > 0) {
    parts.push('> In case of a conflict the project guidelines take precedence over the organization guidelines.');
  }
  return parts.join('\n\n');
}

/** Demote headings by two levels so a guideline's own "# Title" nests under "## <name>". */
export function shiftHeadings(markdown: string): string {
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      return line.replace(/^(#{1,4})(\s)/, (_m, hashes: string, sp: string) => `${hashes}##${sp}`);
    })
    .join('\n');
}
