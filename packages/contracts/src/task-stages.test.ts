import { describe, expect, it } from 'vitest';
import { projectTaskStagesResponseSchema } from './task-stages.ts';

const stages = { t1: { stage: 'build', state: 'working' } };

describe('the stages of a board on the wire (D207)', () => {
  it('reads the answer of an older server, which has only the current stage', () => {
    expect(projectTaskStagesResponseSchema.parse({ stages })).toEqual({ stages });
  });

  it('leaves out a stage it does not know and never reads an unknown state as done', () => {
    const allStages = {
      t1: [
        { stage: 'plan', state: 'done' },
        { stage: 'orbit', state: 'done' },
        { stage: 'build', state: 'sleeping' },
      ],
    };
    expect(projectTaskStagesResponseSchema.parse({ stages, allStages }).allStages).toEqual({
      t1: [
        { stage: 'plan', state: 'done' },
        { stage: 'build', state: 'todo' },
      ],
    });
  });

  it('keeps the current stages when all stages come in a shape it cannot read', () => {
    const parsed = projectTaskStagesResponseSchema.parse({ stages, allStages: { t1: 'later' } });
    expect(parsed.stages).toEqual(stages);
    expect(parsed.allStages).toBeUndefined();
  });
});
