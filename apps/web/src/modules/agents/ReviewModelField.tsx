import type { ReviewerSpec } from '@hive/contracts';
import { Field, Select } from '@/ui';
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
 * PLQ-540 (D52): the model this agent reviews code with. "Different from the author" picks another
 * provider, then another model, then the same model (with a notice) for each review; providers at
 * 95 % of the payer's limit or without an account are skipped. A concrete model never falls back.
 */
export function ReviewModelField({ providers, value, onChange }: { providers: ProviderInfo[]; value: ReviewerSpec[] | null; onChange: (v: ReviewerSpec[] | null) => void }) {
  const current = reviewerValue(value?.[0]);
  const usable = providers.filter((p) => p.available);
  const known = current === OFF || current === AUTO || usable.some((p) => p.models.some((m) => `${p.id}${SEP}${m.id}` === current));
  return (
    <Field label={tr('review.label')} help={tr('review.help')}>
      {(p) => (
        <Select
          {...p}
          value={current}
          onChange={(e) => {
            const spec = reviewerFromValue(e.target.value);
            onChange(spec ? [spec] : null);
          }}
        >
          <option value={OFF}>{tr('review.off')}</option>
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
  );
}
