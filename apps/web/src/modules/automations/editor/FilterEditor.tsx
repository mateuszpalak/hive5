import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button, Field, Input, Select, Textarea, cn, toast } from '@/ui';
import { FILTER_OPS, draftTrigger, filterJsonMessage, filterToRows, parseFilterJson, type Draft, type FilterOp } from '../logic';
import { automationsMessages } from '../messages';
import { filterValues } from '../trigger-events';
import { automationPageMessages } from '../page.messages';

const { t: tr } = automationsMessages;
const { t: td } = automationPageMessages;

export function FilterEditor({ draft, update, error, variables }: { draft: Draft; update: (p: Partial<Draft>) => void; error: string | undefined; variables: string[] }) {
  const advanced = draft.filterJson !== null;
  const [jsonError, setJsonError] = useState<string | null>(null);
  const rows = draft.filters;
  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => update({ filters: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const toggle = () => {
    if (advanced) {
      const parsed = parseFilterJson(draft.filterJson ?? '');
      if (!parsed.ok) {
        setJsonError(filterJsonMessage(parsed.error));
        return;
      }
      const back = filterToRows(parsed.filter);
      if (back === null) {
        toast.warning(tr('thisFilterCannotBeShown'));
        return;
      }
      update({ filterJson: null, filters: back });
    } else {
      const t = draftTrigger({ ...draft, filterJson: null });
      update({ filterJson: JSON.stringify('filter' in t ? (t.filter ?? {}) : {}, null, 2) });
    }
  };
  return (
    <section className="space-y-2.5" aria-labelledby="automation-conditions">
      <h2 id="automation-conditions" className="text-[15px] leading-snug font-semibold">
        {tr('conditions')} {tr('allMustBeMet')}
      </h2>
      {advanced ? (
        <Field label={tr('filterJson')} error={error ?? jsonError ?? undefined} help='Np. { "issue.level": ["error", "fatal"], "message.body": { "$contains": "deploy" } }'>
          {(p) => (
            <Textarea
              {...p}
              value={draft.filterJson ?? ''}
              onChange={(e) => {
                setJsonError(null);
                update({ filterJson: e.target.value });
              }}
              rows={5}
              className="font-mono text-xs"
            />
          )}
        </Field>
      ) : (
        <>
          {rows.length === 0 && <p className="text-xs text-muted">{tr('noConditionsEveryEventRuns')}</p>}
          <datalist id="automation-filter-paths">
            {variables.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] gap-1.5 sm:grid-cols-[1fr_1.3fr_1.2fr_auto]">
              <Input
                value={r.path}
                onChange={(e) => setRow(i, { path: e.target.value })}
                placeholder={tr('fieldEGIssueLevel')}
                list="automation-filter-paths"
                className="col-span-1 font-mono text-xs"
                aria-label={tr('field')}
              />
              <Select value={r.op} onChange={(e) => setRow(i, { op: e.target.value as FilterOp })} className="order-3 col-span-2 sm:order-none sm:col-span-1" aria-label={tr('condition')}>
                {FILTER_OPS.map((o) => (
                  <option key={o.op} value={o.op}>
                    {o.label}
                  </option>
                ))}
              </Select>
              <Input
                value={r.value}
                onChange={(e) => setRow(i, { value: e.target.value })}
                disabled={r.op === 'exists'}
                placeholder={tr('value')}
                list={filterValues(r.path).length > 0 ? `automation-filter-values-${i}` : undefined}
                className="order-4 col-span-2 sm:order-none sm:col-span-1"
                aria-label={tr('value2')}
              />
              <datalist id={`automation-filter-values-${i}`}>
                {filterValues(r.path).map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
              <Button variant="ghost" size="icon-sm" className="self-center" aria-label={tr('removeCondition')} onClick={() => update({ filters: rows.filter((_, j) => j !== i) })}>
                <X className="size-4" />
              </Button>
            </div>
          ))}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!advanced && (
          <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => update({ filters: [...rows, { path: '', op: 'eq', value: '' }] })}>
            {tr('addCondition')}
          </Button>
        )}
        <span className="flex-1" />
        <div role="radiogroup" aria-label={td('filterFormat')} className="flex gap-0.5 rounded-md border border-line p-0.5">
          {[
            { id: 'rows', label: tr('listOfConditions'), checked: !advanced },
            { id: 'json', label: 'JSON', checked: advanced },
          ].map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={o.checked}
              onClick={() => {
                if (!o.checked) toggle();
              }}
              className={cn(
                'flex h-control-sm items-center rounded-[5px] px-2.5 text-small whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                o.checked ? 'bg-selected text-ink' : 'text-muted hover:text-ink',
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
