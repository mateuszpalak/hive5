import type { LocalServerProgress, LocalServerStep } from '@/platform';

export const LOCAL_STEPS: readonly LocalServerStep[] = ['checkingDocker', 'preparing', 'pullingImages', 'startingContainers', 'waitingForServer'];

const RANGE: Record<LocalServerStep, readonly [number, number]> = {
  checkingDocker: [0, 5],
  preparing: [5, 10],
  pullingImages: [10, 70],
  startingContainers: [70, 85],
  waitingForServer: [85, 98],
};

export function stepNumber(step: LocalServerStep): number {
  return LOCAL_STEPS.indexOf(step) + 1;
}

export function progressPercent(progress: LocalServerProgress): number {
  const [from, to] = RANGE[progress.step];
  const { done, total } = progress;
  if (done === null || total === null || total <= 0) return from;
  return Math.round(from + ((to - from) * Math.min(done, total)) / total);
}
