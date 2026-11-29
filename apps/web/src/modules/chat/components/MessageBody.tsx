import { memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useNavigate } from '@tanstack/react-router';
import { platform, useSession } from '@/shell';
import { ChatProfileLink } from './ProfileLink';
import { cn } from '@/ui';
import { markupToMarkdownLinks } from '../mentions';
import { isBareLink, parsePermalink } from '../permalink';
import { MessageRef } from './MessageRef';

const urlTransform = (url: string) => (url.startsWith('mention:') ? url : defaultUrlTransform(url));

function textOf(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
}

/**
 * Chat message markdown (GFM, no raw HTML). Mention markup renders as pills (highlighted when it is
 * me), in-app links use the router, external links open in the system browser.
 */
export const MessageBody = memo(function MessageBody({ body, className }: { body: string; className?: string }) {
  const navigate = useNavigate();
  const { user } = useSession();
  const source = useMemo(() => markupToMarkdownLinks(body), [body]);

  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        if (href?.startsWith('mention:')) {
          const [, kind, id] = href.split(':');
          const me = kind === 'user' && id === user.id;
          const pill = cn(
            'rounded px-1 py-px font-medium',
            me ? 'bg-accent-soft text-accent-hover dark:bg-accent/20 dark:text-accent' : kind === 'agent' ? 'bg-info-soft text-info' : 'bg-surface-3 text-fg',
          );
          if ((kind === 'user' || kind === 'agent') && id) {
            return (
              <ChatProfileLink target={{ kind, id }} name={String(children)} labelled className={cn(pill, 'inline align-baseline hover:underline')}>
                <span data-mention={kind}>{children}</span>
              </ChatProfileLink>
            );
          }
          return (
            <span className={pill} data-mention={kind}>
              {children}
            </span>
          );
        }
        // U9: a pasted link to a message of this app renders as a pill (with the viewer's access)
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
        const permalink = parsePermalink(href, origin);
        if (permalink && href && isBareLink(href, textOf(children))) return <MessageRef link={permalink} />;
        return (
          <a
            href={href}
            className="text-accent-hover underline-offset-2 hover:underline dark:text-accent"
            onClick={(e) => {
              if (!href) return;
              e.preventDefault();
              if (permalink) void navigate({ to: '/chat/$channelId', params: { channelId: permalink.channelId }, search: permalink.search } as never);
              else if (href.startsWith('/')) void navigate({ to: href });
              else void platform.openExternal(href);
            }}
          >
            {children}
          </a>
        );
      },
      code: ({ className: cls, children }) => {
        const block = /language-/.test(cls ?? '') || String(children).includes('\n');
        if (!block) return <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;
        return <code className={cn('font-mono text-[0.85em]', cls)}>{children}</code>;
      },
      pre: ({ children }) => <pre className="my-1.5 overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 scrollbar-thin">{children}</pre>,
      p: ({ children }) => <p className="my-0.5 leading-relaxed whitespace-pre-wrap">{children}</p>,
      ul: ({ children }) => <ul className="my-1 list-disc pl-5">{children}</ul>,
      ol: ({ children }) => <ol className="my-1 list-decimal pl-5">{children}</ol>,
      blockquote: ({ children }) => <blockquote className="my-1 border-l-4 border-border pl-3 text-muted">{children}</blockquote>,
      h1: ({ children }) => <p className="my-1 text-base font-semibold">{children}</p>,
      h2: ({ children }) => <p className="my-1 text-base font-semibold">{children}</p>,
      h3: ({ children }) => <p className="my-1 font-semibold">{children}</p>,
      table: ({ children }) => (
        <div className="my-1.5 overflow-x-auto">
          <table className="border-collapse text-sm">{children}</table>
        </div>
      ),
      th: ({ children }) => <th className="border border-border bg-surface-2 px-2 py-1 text-left font-semibold">{children}</th>,
      td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
      img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} className="my-1 max-h-80 rounded-lg" loading="lazy" />,
      hr: () => <hr className="my-2 border-border" />,
    }),
    [navigate, user.id],
  );

  return (
    <div className={cn('text-[15px] break-words text-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>
        {source}
      </ReactMarkdown>
    </div>
  );
});
