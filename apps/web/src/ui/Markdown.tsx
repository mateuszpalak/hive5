import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChevronRight } from 'lucide-react';
import { platform } from '@/platform';
import { cn } from './cn';
import { splitCollapsibleSections } from './collapsible-sections';
import { externalImagesAsLinks } from './external-images';
import { uiMessages } from './messages';

const components: Components = {
  a: ({ href, children, ...rest }) => (
    <a
      {...rest}
      href={href}
      className="text-link"
      onClick={(e) => {
        if (!href || href.startsWith('/') || href.startsWith('#')) return;
        e.preventDefault();
        void platform.openExternal(href);
      }}
    >
      {children}
    </a>
  ),
  code: ({ className, children, ...rest }) => {
    const block = /language-/.test(className ?? '') || String(children).includes('\n');
    if (!block)
      return (
        <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[0.85em]" {...rest}>
          {children}
        </code>
      );
    return (
      <code className={cn('font-mono text-[0.85em]', className)} {...rest}>
        {children}
      </code>
    );
  },
  pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 scrollbar-thin">{children}</pre>,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-border bg-surface-2 px-2 py-1 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-4 border-border pl-3 text-muted">{children}</blockquote>,
  ul: ({ children, className }) => <ul className={cn('my-1', className?.includes('contains-task-list') ? 'list-none pl-1' : 'list-disc pl-5')}>{children}</ul>,
  input: ({ type, checked }) =>
    type === 'checkbox' ? (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        disabled
        readOnly
        className="mr-1.5 size-3.5 align-[-2px] accent-accent"
        aria-label={checked ? uiMessages.t('markdown.done') : uiMessages.t('markdown.todo')}
      />
    ) : null,
  ol: ({ children }) => <ol className="my-1 list-decimal pl-5">{children}</ol>,
  h1: ({ children }) => <h1 className="mt-3 mb-1 font-sans text-xl font-semibold tracking-normal">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-3 mb-1 font-sans text-lg font-semibold tracking-normal">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2 mb-1 font-semibold">{children}</h3>,
  p: ({ children }) => <p className="my-1 leading-relaxed">{children}</p>,
  hr: () => <hr className="my-3 border-border" />,
  img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} className="my-2 max-h-96 rounded-lg" loading="lazy" />,
};

const EMPTY_TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\])[ \t]*$/;

export function withEmptyTasks(md: string): string {
  if (!md.includes('[')) return md;
  let fence: string | null = null;
  return md
    .split('\n')
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (fence === null) fence = f[1]![0]!;
        else if (f[1]![0] === fence) fence = null;
        return line;
      }
      return fence === null && EMPTY_TASK_RE.test(line) ? line.replace(EMPTY_TASK_RE, '$1 \u00a0') : line;
    })
    .join('\n');
}

function MarkdownText({ children }: { children: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[externalImagesAsLinks]} components={components}>
      {withEmptyTasks(children)}
    </ReactMarkdown>
  );
}

function MarkdownParts({ children }: { children: string }) {
  return splitCollapsibleSections(children).map((part, i) =>
    part.kind === 'text' ? (
      <MarkdownText key={i}>{part.text}</MarkdownText>
    ) : (
      <details key={i} className="group/section my-2">
        <summary className="flex min-h-control-sm cursor-pointer list-none items-start gap-1.5 rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-touch [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="mt-2 size-3.5 shrink-0 text-subtle transition-transform group-open/section:rotate-90 motion-reduce:transition-none" />
          <div className="min-w-0 flex-1">
            <MarkdownText>{part.title}</MarkdownText>
          </div>
        </summary>
        <div className="pl-5">
          <MarkdownParts>{part.body}</MarkdownParts>
        </div>
      </details>
    ),
  );
}

export const Markdown = memo(function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn('text-sm break-words text-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}>
      <MarkdownParts>{children}</MarkdownParts>
    </div>
  );
});
