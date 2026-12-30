import { useState } from 'react';
import { LINEAR_NO_PROJECT, taskLinearProjectsResponseSchema, type TaskLinearProject } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Choice, cn, Input, Skeleton } from '@/ui';
import { projectSetupMessages } from './project-setup.messages';
import { useSession } from './session';

const SEARCH_FROM = 8;

interface Row {
  id: string;
  name: string;
  closed: boolean;
}

function ProjectRow({ row, checked, onToggle }: { row: Row; checked: boolean; onToggle: () => void }) {
  const { t } = projectSetupMessages.useT();
  return (
    <Choice
      multiple
      layout="row"
      checked={checked}
      onChange={onToggle}
      className="h-auto min-h-control-md border-transparent py-1 aria-checked:border-transparent aria-checked:bg-selected pointer-coarse:min-h-11"
    >
      <span aria-hidden className={cn('grid size-4 shrink-0 place-items-center rounded border', checked ? 'border-honey bg-honey text-on-honey' : 'border-line-strong')}>
        {checked && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
      {row.closed && <span className="shrink-0 text-xs text-subtle">{t('linear.closed')}</span>}
    </Choice>
  );
}

function ProjectList({ projects, chosen, onChange }: { projects: readonly TaskLinearProject[]; chosen: readonly string[]; onChange: (ids: string[]) => void }) {
  const { t } = projectSetupMessages.useT();
  const [search, setSearch] = useState('');
  const known = new Set([LINEAR_NO_PROJECT, ...projects.map((p) => p.id)]);
  const rows: Row[] = [
    ...projects,
    { id: LINEAR_NO_PROJECT, name: t('linear.none'), closed: false },
    ...chosen.filter((id) => !known.has(id)).map((id) => ({ id, name: t('linear.gone'), closed: false })),
  ];
  const wanted = search.trim().toLowerCase();
  const shown = rows.filter((row) => row.name.toLowerCase().includes(wanted));
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id]);
  return (
    <div className="space-y-2">
      {rows.length > SEARCH_FROM && <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('linear.search')} aria-label={t('linear.search')} />}
      <div role="group" aria-label={t('linear.title')} className="max-h-64 space-y-0.5 overflow-y-auto rounded-md border border-line p-1 scrollbar-thin">
        {shown.map((row) => (
          <ProjectRow key={row.id} row={row} checked={chosen.includes(row.id)} onToggle={() => toggle(row.id)} />
        ))}
        {shown.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">{t('linear.noMatch')}</p>}
      </div>
    </div>
  );
}

export function LinearProjectsField({ chosen, onChange, connected }: { chosen: readonly string[]; onChange: (ids: string[]) => void; connected: boolean }) {
  const { org } = useSession();
  const { t } = projectSetupMessages.useT();
  const { data, isPending, isFetching, refetch } = useQuery({
    queryKey: ['core', 'linear-projects', org.id],
    queryFn: () => api.get('/api/tasks/linear/projects', taskLinearProjectsResponseSchema),
    enabled: connected,
    retry: false,
  });
  const count = chosen.length > 0 && <p className="text-sm text-muted">{t('linear.count', { count: chosen.length })}</p>;
  if (!connected || data?.problem === 'not_connected') {
    return (
      <>
        <p className="text-sm text-muted">{t('linear.connectFirst')}</p>
        {count}
      </>
    );
  }
  if (isPending) return <Skeleton className="h-24 w-full" />;
  if (!data || data.problem) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted">{data?.problem === 'outdated' ? t('linear.outdated') : t('linear.failed')}</p>
        {data?.message && <p className="text-xs text-subtle">{data.message}</p>}
        {count}
        {data?.problem !== 'outdated' && (
          <Button size="sm" loading={isFetching} onClick={() => void refetch()}>
            {t('linear.retry')}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div>
        <p className="text-sm font-medium">{t('linear.title')}</p>
        <p className="text-xs text-muted">{t('linear.lead')}</p>
      </div>
      <ProjectList projects={data.projects} chosen={chosen} onChange={onChange} />
    </div>
  );
}
