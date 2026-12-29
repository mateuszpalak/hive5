import type { AutomationActionDef, AutomationOptions } from '../types';
import type { Draft } from '../logic';
import { automationsMessages } from '../messages';
import { NeedsTaskWarning } from '../NeedsTaskWarning';
import { ActionCard, AddActionMenu, FirstActionTiles } from './ActionCard';
import { FieldErrorText, SectionHeading, type UpdateDraft } from './parts';
import type { DraftErrors } from './steps';
import { variableGroups } from './variables';

const { t: tr } = automationsMessages;

const MAX_ACTIONS = 10;

export function ActionsSection({
  draft,
  update,
  setDraft,
  options,
  errors,
  wizard = false,
}: {
  draft: Draft;
  update: UpdateDraft;
  setDraft: (d: Draft) => void;
  options: AutomationOptions | undefined;
  errors: DraftErrors;
  wizard?: boolean;
}) {
  const add = (action: AutomationActionDef) => update({ actions: [...draft.actions, action] });
  const move = (from: number, dir: -1 | 1) => {
    const next = [...draft.actions];
    const [moved] = next.splice(from, 1);
    next.splice(from + dir, 0, moved!);
    update({ actions: next });
  };
  return (
    <section className="flex flex-col gap-3" aria-label={tr('actions')}>
      {!wizard && <SectionHeading divided title={tr('actions')} description={tr('runInOrderAnError')} />}
      {errors['actions'] && <FieldErrorText text={errors['actions']} className="text-sm" />}
      {draft.actions.length === 0 ? (
        <FirstActionTiles onAdd={add} />
      ) : (
        <>
          <ol className="space-y-3">
            {draft.actions.map((action, i) => (
              <ActionCard
                key={i}
                index={i}
                count={draft.actions.length}
                action={action}
                error={errors[`action.${i}`]}
                options={options}
                draft={draft}
                variables={variableGroups(draft, options, i)}
                warning={<NeedsTaskWarning draft={draft} index={i} workflows={options?.workflows} onFix={setDraft} />}
                onChange={(a) => update({ actions: draft.actions.map((x, j) => (j === i ? a : x)) })}
                onRemove={() => update({ actions: draft.actions.filter((_, j) => j !== i) })}
                onMove={(dir) => move(i, dir)}
              />
            ))}
          </ol>
          <div>
            <AddActionMenu disabled={draft.actions.length >= MAX_ACTIONS} onAdd={add} />
          </div>
        </>
      )}
    </section>
  );
}
