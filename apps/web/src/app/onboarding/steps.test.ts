import { describe, expect, it } from 'vitest';
import { canSkip, onboardingGate, planOnboarding, progressOf, projectStepMode, skipRest, type OnboardingPlanInput } from './steps';

const nothingDone: OnboardingPlanInput['done'] = { device: false, ai: false, agents: false, team: false };
const allModules: OnboardingPlanInput['available'] = { device: true, ai: true, agents: true };
const base: OnboardingPlanInput = { mode: 'flow', role: 'owner', hasCurrentProject: false, available: allModules, done: nothingDone };

describe('onboarding gate (D76)', () => {
  it('shows the flow until it is finished, with a spinner while the projects load', () => {
    expect(onboardingGate({ pending: true, projectsReady: false, projectCount: 0 })).toBe('loading');
    expect(onboardingGate({ pending: true, projectsReady: true, projectCount: 0 })).toBe('flow');
    expect(onboardingGate({ pending: true, projectsReady: true, projectCount: 3 })).toBe('flow');
  });

  it('after the flow: only the project step when the org has no project left, else the shell', () => {
    expect(onboardingGate({ pending: false, projectsReady: true, projectCount: 0 })).toBe('project');
    expect(onboardingGate({ pending: false, projectsReady: true, projectCount: 1 })).toBeNull();
    // the shell shows while the projects load (no spinner for existing users)
    expect(onboardingGate({ pending: false, projectsReady: false, projectCount: 0 })).toBeNull();
  });
});

describe('onboarding plan (D76)', () => {
  it('a new admin in a fresh org gets every step, the device before the AI account', () => {
    expect(planOnboarding(base)).toEqual(['welcome', 'project', 'device', 'ai', 'agents', 'team', 'done']);
    expect(planOnboarding({ ...base, role: 'admin' })).toEqual(['welcome', 'project', 'device', 'ai', 'agents', 'team', 'done']);
  });

  it('a member never gets "Invite the team"', () => {
    expect(planOnboarding({ ...base, role: 'member' })).toEqual(['welcome', 'project', 'device', 'ai', 'agents', 'done']);
  });

  it('leaves out steps that are already done', () => {
    expect(planOnboarding({ ...base, hasCurrentProject: true, done: { device: true, ai: true, agents: true, team: true } })).toEqual(['welcome', 'done']);
    expect(planOnboarding({ ...base, role: 'member', done: { ...nothingDone, agents: true } })).toEqual(['welcome', 'project', 'device', 'ai', 'done']);
  });

  it('keeps the project step unless my current project is set (it is the only requirement)', () => {
    expect(planOnboarding({ ...base, done: { device: true, ai: true, agents: true, team: true } })).toEqual(['welcome', 'project', 'done']);
    expect(planOnboarding({ ...base, hasCurrentProject: true })).not.toContain('project');
  });

  it('leaves out a step whose module is not there', () => {
    expect(planOnboarding({ ...base, available: { device: false, ai: true, agents: false } })).toEqual(['welcome', 'project', 'ai', 'team', 'done']);
  });

  it('runs only the project step when the org has no project left', () => {
    expect(planOnboarding({ ...base, mode: 'project', hasCurrentProject: false })).toEqual(['project']);
  });

  it('never offers Skip on the project, welcome or done steps', () => {
    expect(canSkip('project')).toBe(false);
    expect(canSkip('welcome')).toBe(false);
    expect(canSkip('done')).toBe(false);
    for (const s of ['device', 'ai', 'agents', 'team'] as const) expect(canSkip(s)).toBe(true);
  });

  it('"Finish later" only once the project step is behind, skipping the rest', () => {
    const steps = planOnboarding(base);
    expect(skipRest(steps, 0)).toBeNull(); // welcome: the project is still ahead
    expect(skipRest(steps, 1)).toBeNull(); // on the project step
    expect(skipRest(steps, 2)).toEqual(['device', 'ai', 'agents', 'team']);
    expect(skipRest(steps, 4)).toEqual(['agents', 'team']);
    // no project step in the plan: allowed from the start
    expect(skipRest(['welcome', 'device', 'done'], 0)).toEqual(['device']);
  });

  it('counts progress without the welcome and done frames', () => {
    const steps = planOnboarding({ ...base, role: 'member' }); // welcome project device ai agents done
    expect(progressOf(steps, 0)).toEqual({ current: 0, total: 4 });
    expect(progressOf(steps, 1)).toEqual({ current: 1, total: 4 });
    expect(progressOf(steps, 4)).toEqual({ current: 4, total: 4 });
    expect(progressOf(steps, 5)).toEqual({ current: 4, total: 4 });
  });

  it('picks from existing projects, or creates the first one', () => {
    expect(projectStepMode(0)).toBe('create');
    expect(projectStepMode(2)).toBe('pick');
  });
});
