import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Bot, Building2, ChevronDown, FolderKanban, Plus, ScrollText, Store } from 'lucide-react';
import { useSession, useWsEvent, queryClient } from '@/shell';
import { Badge, Button, Card, CardHeader, EmptyState, Markdown, Select, Spinner, Switch, cn, toast } from '@/ui';
import { kKeys, useRules, useSetDisabledGuidelines } from './api';
import { KnowledgeHeader } from './components';
import { timeAgo } from './labels';
import type { DocSummary } from './types';

/** /knowledge/rules — org guidelines (incl. marketplace) + project rules, merged preview for agents. */
export function RulesPage() {
  const { projects, project: current, org } = useSession();
  const [projectId, setProjectId] = useState<string | null>(current?.id ?? projects[0]?.id ?? null);
  const effective = projectId && projects.some((p) => p.id === projectId) ? projectId : (projects[0]?.id ?? null);
  const rules = useRules(effective);
  const navigate = useNavigate();
  useWsEvent('knowledge.rules.changed', () => void queryClient.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'rules'] }));

  const header = (
    <KnowledgeHeader
      section="rules"
      title="Zasady projektu"
      description="Zasady organizacji i projektu są dołączane do instrukcji każdego agenta."
      actions={
        projects.length > 0 && (
          <Select value={effective ?? ''} onChange={(e) => setProjectId(e.target.value)} aria-label="Projekt" className="w-44 sm:w-56">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )
      }
    />
  );

  if (!effective) {
    return (
      <div className="flex h-full flex-col">
        {header}
        <EmptyState className="flex-1" icon={<FolderKanban />} title="Brak projektów" description="Utwórz projekt w Ustawieniach, aby ustalić jego zasady." />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rules.isLoading || !rules.data ? (
          <Spinner className="mx-auto my-10 size-5" />
        ) : (
          <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
            <Card>
              <CardHeader
                title={
                  <span className="inline-flex items-center gap-2">
                    <FolderKanban className="size-4 text-muted" /> Zasady projektu
                  </span>
                }
                description="Specyficzne dla tego projektu — mają pierwszeństwo przed zasadami organizacji."
                actions={
                  rules.data.canManage && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Plus className="size-4" />}
                      onClick={() => void navigate({ to: '/knowledge/new', search: { scope: 'project', projectId: effective, type: 'guideline' } as never })}
                    >
                      Dodaj zasadę
                    </Button>
                  )
                }
              />
              <RuleList docs={rules.data.projectRules} empty="Ten projekt nie ma jeszcze własnych zasad." />
            </Card>

            <OrgGuidelines projectId={effective} rules={rules.data.orgGuidelines} canManage={rules.data.canManage} />

            <PreviewCard text={rules.data.text} />
          </div>
        )}
      </div>
    </div>
  );
}

function RuleList({ docs, empty }: { docs: DocSummary[]; empty: string }) {
  if (docs.length === 0) return <p className="px-4 py-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {docs.map((d) => (
        <li key={d.id}>
          <RuleRow doc={d} />
        </li>
      ))}
    </ul>
  );
}

function RuleRow({ doc, trailing, muted }: { doc: DocSummary; trailing?: ReactNode; muted?: boolean }) {
  return (
    <div className={cn('flex items-center gap-3 px-4 py-3', muted && 'opacity-60')}>
      <ScrollText className="size-4 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/knowledge/doc/$docId" params={{ docId: doc.id } as never} className="font-medium hover:underline">
            {doc.title}
          </Link>
          {doc.source === 'marketplace' && (
            <Badge tone="info">
              <Store className="size-3" /> Marketplace
            </Badge>
          )}
        </div>
        <p className="line-clamp-1 text-xs text-muted">{doc.excerpt || 'Brak treści'}</p>
        <p className="text-xs text-subtle">
          {doc.authorName} · {timeAgo(doc.updatedAt)}
        </p>
      </div>
      {trailing}
    </div>
  );
}

function OrgGuidelines({ projectId, rules, canManage }: { projectId: string; rules: (DocSummary & { enabled: boolean })[]; canManage: boolean }) {
  const setDisabled = useSetDisabledGuidelines(projectId);
  const navigate = useNavigate();
  const { hasRole } = useSession();
  const toggle = (id: string, enabled: boolean) => {
    const disabled = rules.filter((r) => (r.id === id ? !enabled : !r.enabled)).map((r) => r.id);
    setDisabled.mutate(disabled, { onError: (err) => toast.error('Nie udało się zmienić', { description: (err as Error).message }) });
  };
  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Building2 className="size-4 text-muted" /> Zasady organizacji
          </span>
        }
        description="Zasady całej organizacji, także zainstalowane z marketplace. Wyłącz te, które nie dotyczą projektu."
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace' })}>
              Marketplace
            </Button>
            {hasRole('admin') && (
              <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new', search: { scope: 'org', type: 'guideline' } as never })}>
                Nowa
              </Button>
            )}
          </div>
        }
      />
      {rules.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted">Brak zasad organizacji. Zainstaluj zasady (np. TypeScript, Git/PR) z marketplace.</p>
      ) : (
        <ul className="divide-y divide-border">
          {rules.map((r) => (
            <li key={r.id}>
              <RuleRow
                doc={r}
                muted={!r.enabled}
                trailing={
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <span className="hidden sm:inline">{r.enabled ? 'Włączone' : 'Wyłączone'}</span>
                    <Switch checked={r.enabled} onChange={(v) => toggle(r.id, v)} disabled={!canManage || setDisabled.isPending} label={`Zasada „${r.title}” w projekcie`} />
                  </label>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PreviewCard({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Bot className="size-4 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Co widzą agenci</span>
          <span className="block text-sm text-muted">Połączone zasady dołączane do instrukcji agentów w tym projekcie.</span>
        </span>
        <ChevronDown className={cn('size-4 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-border p-4">
          {text ? <Markdown>{text}</Markdown> : <p className="text-sm text-muted">Brak zasad — agenci nie dostaną dodatkowych instrukcji.</p>}
        </div>
      )}
    </Card>
  );
}
