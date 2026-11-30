import { describe, expect, it } from 'vitest';
import { excerpt, extractDocLinks, mergeLinks, normalizeTags, prefixTsQuery, renderGuidelines, shiftHeadings } from './text.ts';
import { resolveEntry } from './guidelines.ts';

const A = '0b5e6a40-5f0e-4a39-9e3a-1d3c1f4b2a10';
const B = '7c8d9e10-1111-4222-8333-944455566677';

describe('normalizeTags', () => {
  it('trims, lowercases, dedupes and slugs', () => {
    expect(normalizeTags(['#Backend API ', 'backend-api', 'Zażółć', '', '  '])).toEqual(['backend-api', 'zażółć']);
  });
  it('limits count and length', () => {
    const tags = normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`));
    expect(tags).toHaveLength(20);
    expect(normalizeTags(['x'.repeat(100)])[0]).toHaveLength(40);
  });
});

describe('extractDocLinks', () => {
  it('finds app links and wiki links in order', () => {
    const body = `See [[${B}|plan]] and [ADR](/knowledge/doc/${A}) or [abs](https://hive.example.com/knowledge/doc/${B.toUpperCase()}?x=1).`;
    expect(extractDocLinks(body)).toEqual([B, A]);
  });
  it('ignores other urls', () => {
    expect(extractDocLinks(`[x](/tasks/${A}) ${A}`)).toEqual([]);
  });
  it('mergeLinks dedupes and drops self', () => {
    expect(mergeLinks([A.toUpperCase()], `[[${A}]] [[${B}]]`, B)).toEqual([A]);
  });
});

describe('prefixTsQuery', () => {
  it('builds a safe prefix query', () => {
    expect(prefixTsQuery("arch dec'; DROP")).toBe('arch:* & dec:* & drop:*');
    expect(prefixTsQuery('zażółć')).toBe('zażółć:*');
    expect(prefixTsQuery(' !!! ')).toBeNull();
  });
});

describe('excerpt', () => {
  it('strips markdown', () => {
    expect(excerpt('# Title\n\n**Important**: see [link](http://x) and `code`\n```\nignored\n```')).toBe('Title Important: see link and code');
  });
  it('truncates', () => {
    expect(excerpt('a'.repeat(300), 10)).toBe(`${'a'.repeat(9)}…`);
  });
});

describe('renderGuidelines', () => {
  it('renders org then project rules with demoted headings', () => {
    const text = renderGuidelines({
      org: [{ title: 'TypeScript', body: '# TS\n- strict\n```\n# not a heading\n```' }],
      project: [{ title: 'Repo', body: 'Use pnpm' }],
      projectName: 'Sklep',
    });
    expect(text).toContain('# Organization guidelines\n\n## TypeScript\n\n### TS');
    expect(text).toContain('```\n# not a heading\n```');
    expect(text).toContain('# Guidelines of the project "Sklep"\n\n## Repo\n\nUse pnpm');
    expect(text).toContain('take precedence');
  });
  it('is empty without guidelines', () => {
    expect(renderGuidelines({ org: [], project: [] })).toBe('');
  });
  it('shiftHeadings keeps fenced code', () => {
    expect(shiftHeadings('## a\n~~~\n## b\n~~~')).toBe('#### a\n~~~\n## b\n~~~');
  });
});

describe('resolveEntry', () => {
  it('refuses path traversal', () => {
    expect(resolveEntry('/catalog/x/1.0.0', 'GUIDELINE.md')).toBe('/catalog/x/1.0.0/GUIDELINE.md');
    expect(resolveEntry('/catalog/x/1.0.0', '../../secret')).toBeNull();
    expect(resolveEntry('/catalog/x/1.0.0', '/etc/passwd')).toBeNull();
  });
});

describe('snippets', () => {
  it('cleanSnippet strips markdown and keeps only hit markers', async () => {
    const { cleanSnippet, markdownToText } = await import('./text.ts');
    expect(cleanSnippet('## Decision\n\nWe use **Postgres** with `SKIP LOCKED`')).toBe('Decision We use **Postgres** with SKIP LOCKED');
    expect(markdownToText('| A | B |\n|---|:---:|\n| 1 | 2 |')).toBe('A B 1 2');
  });
});
