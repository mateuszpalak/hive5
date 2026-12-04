import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { BookOpen, Brain, Building2, Code2, FolderKanban, Lock, Plug, ScrollText, Search, X } from 'lucide-react';
import type { KnowledgeDocType, KnowledgeScope } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Dialog, Input, NavTabs, PageHeader, Spinner, cn, type NavTabItem, type PageWidth } from '@/ui';
import { useSearch } from './api';
import { highlightSegments, parseTags } from './diff';
import { SCOPE_LABEL, TYPE_ICON, TYPE_LABEL, TYPE_SHORT } from './labels';
import type { DocSummary } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

type Section = 'docs' | 'code' | 'memory' | 'rules' | 'mcp';

function section(id: Section, to: string, icon: ReactNode): { id: Section; to: string; label: string; icon: ReactNode } {
  return {
    id,
    to,
    get label() {
      return tr(`section.${id}`);
    },
    icon,
  };
}

export const SECTIONS: { id: Section; to: string; label: string; icon: ReactNode }[] = [
  section('docs', '/knowledge', <BookOpen />),
  section('code', '/knowledge/code', <Code2 />),
  section('memory', '/knowledge/memory', <Brain />),
  section('rules', '/knowledge/rules', <ScrollText />),
  section('mcp', '/knowledge/mcp', <Plug />),
];

/**
 * The Knowledge section's one width (D69): the header and the tabs keep it on every tab, so the title
 * never jumps; Documents needs the full width (tree pane + list), the narrower tabs left-align their
 * column inside it (`KNOWLEDGE_CONTENT` + a max width).
 */
export const KNOWLEDGE_WIDTH: PageWidth = 'full';
/** the frame of a narrower tab's content: the section's width and padding; put a `max-w-*` column inside */
export const KNOWLEDGE_CONTENT = 'mx-auto w-full p-4 sm:p-6';

/** Header + the section's tabs (Documents, Code, My memory, Project rules, MCP; D59), shared by every knowledge page. */
export function KnowledgeHeader({ section, title, description, actions }: { section: Section; title?: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  const items: NavTabItem<Section>[] = SECTIONS.map((s) => ({ id: s.id, label: s.label, icon: s.icon, to: s.to }));
  return (
    <div className="shrink-0">
      <PageHeader width={KNOWLEDGE_WIDTH} title={title ?? tr('knowledge')} description={description} actions={actions} />
      <NavTabs<Section> width={KNOWLEDGE_WIDTH} label={tr('knowledge')} value={section} items={items} />
    </div>
  );
}

export function TypeBadge({ type, short = true }: { type: KnowledgeDocType; short?: boolean }) {
  const Icon = TYPE_ICON[type];
  return (
    <Badge tone={type === 'guideline' ? 'accent' : 'neutral'}>
      <Icon className="size-3" />
      {short ? TYPE_SHORT[type] : TYPE_LABEL[type]}
    </Badge>
  );
}

export function useScopeLabel(): (scope: KnowledgeScope) => string {
  const { projects } = useSession();
  return (scope) => {
    if (scope.kind === 'project') return projects.find((p) => p.id === scope.projectId)?.name ?? SCOPE_LABEL.project;
    return SCOPE_LABEL[scope.kind];
  };
}

export function ScopeBadge({ scope }: { scope: KnowledgeScope }) {
  const label = useScopeLabel();
  const Icon = scope.kind === 'org' ? Building2 : scope.kind === 'project' ? FolderKanban : scope.kind === 'user' ? Lock : Brain;
  return (
    <Badge tone={scope.kind === 'user' ? 'accent' : 'neutral'}>
      <Icon className="size-3" />
      {label(scope)}
    </Badge>
  );
}

export function TagList({ tags, onClick }: { tags: string[]; onClick?: (tag: string) => void }) {
  if (tags.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {tags.map((t) =>
        onClick ? (
          <button key={t} type="button" onClick={() => onClick(t)} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-muted hover:bg-surface-3 hover:text-fg">
            #{t}
          </button>
        ) : (
          <span key={t} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
            #{t}
          </span>
        ),
      )}
    </span>
  );
}

/** Search snippet with **highlights**. */
export function Highlight({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {highlightSegments(text).map((s, i) =>
        s.hit ? (
          <mark key={i} className="rounded bg-accent-soft px-0.5 text-fg">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </span>
  );
}

/** Chips input for tags (Enter / comma adds, Backspace removes the last one). */
export function TagsInput({ value, onChange, id }: { value: string[]; onChange: (tags: string[]) => void; id?: string }) {
  const [draft, setDraft] = useState('');
  const commit = () => {
    const next = parseTags([...value, draft].join(','));
    if (draft.trim()) onChange(next);
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  return (
    <div className="flex min-h-control-md flex-wrap items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
      {value.map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-1 pl-1.5 text-xs">
          #{t}
          <button type="button" aria-label={tr('removeTag', { t })} onClick={() => onChange(value.filter((x) => x !== t))} className="rounded text-muted hover:text-fg">
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={commit}
        placeholder={value.length ? '' : tr('eGBackendPayments')}
        className="min-w-24 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-subtle"
      />
    </div>
  );
}

/** Dialog to find a document (used for linking). */
export function DocPickerDialog({
  open,
  onClose,
  onPick,
  excludeId,
  title,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (doc: Pick<DocSummary, 'id' | 'title'>) => void;
  excludeId?: string;
  title?: string;
}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(h);
  }, [q]);
  useEffect(() => {
    if (!open) setQ('');
  }, [open]);
  const search = useSearch({ q: debounced, limit: 15 }, open);
  const hits = (search.data?.hits ?? []).filter((h) => h.doc.id !== excludeId);
  return (
    <Dialog open={open} onClose={onClose} title={title ?? tr('insertDocLink')}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
          <Input autoFocus data-autofocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('searchByTitleOrContent')} className="pl-8" />
        </div>
        {search.isFetching && <Spinner className="mx-auto size-4" />}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {hits.map((h) => (
            <li key={h.doc.id}>
              <button
                type="button"
                className="flex w-full flex-col items-start gap-1 px-3 py-2 text-left hover:bg-surface-2"
                onClick={() => {
                  onPick({ id: h.doc.id, title: h.doc.title });
                  onClose();
                }}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <TypeBadge type={h.doc.type} />
                  {h.doc.title}
                </span>
                {h.snippet && <Highlight text={h.snippet} className="line-clamp-2 text-xs text-muted" />}
              </button>
            </li>
          ))}
          {debounced && !search.isFetching && hits.length === 0 && <li className="px-3 py-4 text-center text-sm text-muted">{tr('noResults')}</li>}
          {!debounced && <li className="px-3 py-4 text-center text-sm text-muted">{tr('startTypingToFindA')}</li>}
        </ul>
      </div>
    </Dialog>
  );
}

/**
 * Intercept clicks on in-app links inside rendered markdown (e.g. /knowledge/doc/<id>) so they
 * use the router instead of a full page load (important in the desktop/mobile shell).
 */
export function useInternalLinkHandler(): (e: MouseEvent<HTMLElement>) => void {
  const navigate = useNavigate();
  return (e) => {
    const a = (e.target as HTMLElement).closest('a');
    const href = a?.getAttribute('href');
    if (!href || !href.startsWith('/') || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    void navigate({ to: href });
  };
}

/** Current search params as strings. */
export function useSearchParams(): Record<string, string | undefined> {
  const search = useRouterState({ select: (s): Record<string, unknown> => s.location.search });
  return useMemo(() => {
    const out: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(search)) if (v !== undefined && v !== null && v !== '') out[k] = String(v);
    return out;
  }, [search]);
}

/** Small list row for related docs (links / backlinks). */
export function DocMiniList({ docs, empty, onOpen }: { docs: DocSummary[]; empty: string; onOpen: (id: string) => void }) {
  if (docs.length === 0) return <p className="px-1 text-sm text-subtle">{empty}</p>;
  return (
    <ul className="space-y-1">
      {docs.map((d) => {
        const Icon = TYPE_ICON[d.type];
        return (
          <li key={d.id}>
            <button type="button" onClick={() => onOpen(d.id)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{d.title}</span>
                <span className="block truncate text-xs text-muted">{d.excerpt || TYPE_LABEL[d.type]}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('px-1 pb-2 text-xs font-semibold tracking-wide text-subtle uppercase', className)}>{children}</h2>;
}

export { ListSection } from '@/ui';

/** Autosizing textarea ref helper. */
export function useAutosize(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 320)}px`;
  }, [value]);
  return ref;
}
