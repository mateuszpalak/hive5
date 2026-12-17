import { describe, expect, it } from 'vitest';
import { progressPercent, stepNumber } from './local-progress';

describe('local server progress', () => {
  it('numbers the steps and maps them to a growing percentage', () => {
    expect(stepNumber('checkingDocker')).toBe(1);
    expect(stepNumber('waitingForServer')).toBe(5);
    expect(progressPercent({ step: 'checkingDocker', done: null, total: null })).toBe(0);
    expect(progressPercent({ step: 'pullingImages', done: 0, total: 2 })).toBe(10);
    expect(progressPercent({ step: 'pullingImages', done: 1, total: 2 })).toBe(40);
    expect(progressPercent({ step: 'pullingImages', done: 5, total: 2 })).toBe(70);
    expect(progressPercent({ step: 'pullingImages', done: 1, total: null })).toBe(10);
    expect(progressPercent({ step: 'startingContainers', done: null, total: null })).toBe(70);
  });
});
