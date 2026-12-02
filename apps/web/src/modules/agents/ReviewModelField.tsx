import { Plus, X } from 'lucide-react';
import { MAX_REVIEWERS, type ReviewerSpec } from '@hive/contracts';
import { Button, Field, Select } from '@/ui';
import type { ProviderInfo } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

const OFF = '';
const AUTO = 'auto';
const SEP = '/';

/** select value of one reviewer spec: '' (off), 'auto' or `<provider>/<model>` */
export function reviewerValue(spec: ReviewerSpec | null | undefined): string {
  if (!spec) return OFF;
  if (spec.kind === 'different_from_author') return AUTO;
  return `${spec.provider}${SEP}${spec.model ?? ''}`;
}

export function reviewerFromValue(value: string): ReviewerSpec | null {
  if (value === OFF) return null;
  if (value === AUTO) return { kind: 'different_from_author' };
  const at = value.indexOf(SEP);
  const provider = at < 0 ? value : value.slice(0, at);
  const model = at < 0 ? '' : value.slice(at + 1);
  return model ? { kind: 'model', provider, model } : { kind: 'model', provider };
}

/**
 * PLQ-540 / PLQ-541 (D52): the models this agent reviews code with, up to 3. "Different from the
 * author" picks another provider, then another model, then the same model (with a notice);
 * providers at 95 % of the payer's limit or without an account are skipped. A concrete model never
 * falls back. With several reviewers a workflow review step starts one run per reviewer and merges
 * the findings; each run costs about as much as one review.
 */
export function ReviewModelField({ providers, value, onChange }: { providers: ProviderInfo[]; value: ReviewerSpec[] | null; onChange: (v: ReviewerSpec[] | null) => void }) {
  const list = value ?? [];
  const rows = list.length ? list : [null];
  const usable = providers.filter((p) => p.available);
  const update = (i: number, spec: ReviewerSpec | null) => {
    const next = rows.map((r, k) => (k === i ? spec : r)).filter((r): r is ReviewerSpec => r !== null);
    onChange(next.length ? next : null);
  };
  return (
    <div className="space-y-2">
      {rows.map((spec, i) => {
        const current = reviewerValue(spec);
        const known = current === OFF || current === AUTO || usable.some((p) => p.models.some((m) => `${p.id}${SEP}${m.id}` === current));
        return (
          <div key={i} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label={rows.length > 1 ? tr('review.labelN', { n: i + 1 }) : tr('review.label')}>
                {(p) => (
                  <Select {...p} value={current} onChange={(e) => update(i, reviewerFromValue(e.target.value))}>
                    <option value={OFF}>{i === 0 && rows.length === 1 ? tr('review.off') : tr('review.remove')}</option>
                    <option value={AUTO}>{tr('review.auto')}</option>
                    {usable.map((prov) => (
                      <optgroup key={prov.id} label={prov.name}>
                        {prov.models.map((m) => (
                          <option key={m.id} value={`${prov.id}${SEP}${m.id}`}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {!known && <option value={current}>{current}</option>}
                  </Select>
                )}
              </Field>
            </div>
            {rows.length > 1 && <Button type="button" variant="ghost" size="icon" icon={<X className="size-4" />} aria-label={tr('review.removeN', { n: i + 1 })} onClick={() => update(i, null)} />}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {list.length > 0 && list.length < MAX_REVIEWERS && (
          <Button type="button" variant="outline" size="sm" icon={<Plus className="size-4" />} onClick={() => onChange([...list, { kind: 'different_from_author' }])}>
            {tr('review.add')}
          </Button>
        )}
        {list.length > 1 && <span className="text-xs text-muted">{tr('review.cost', { n: list.length })}</span>}
      </div>
      <p className="text-xs text-muted">{tr('review.help')}</p>
    </div>
  );
}
