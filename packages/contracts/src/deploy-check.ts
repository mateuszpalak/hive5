import { z } from 'zod';
import { httpUrlSchema } from './external-url.ts';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const DEPLOY_CHECK_STATES = ['waiting', 'watching', 'healthy', 'regression', 'uncertain', 'unchecked'] as const;
export type DeployCheckState = (typeof DEPLOY_CHECK_STATES)[number];

export const DEPLOY_UNCHECKED_REASONS = ['off', 'sentry_not_connected', 'no_sentry_project', 'no_permission', 'no_commit', 'no_release', 'no_deploy', 'github_failed', 'sentry_failed'] as const;
export const DEPLOY_UNCERTAIN_REASONS = ['another_release', 'no_sessions', 'little_traffic', 'no_comparison', 'slight_rise', 'new_issues', 'sentry_failed'] as const;
export const DEPLOY_REGRESSION_REASONS = ['errors_rose', 'new_error'] as const;
export const DEPLOY_CHECK_REASONS = [
  ...DEPLOY_UNCHECKED_REASONS,
  'another_release',
  'no_sessions',
  'little_traffic',
  'no_comparison',
  'slight_rise',
  'new_issues',
  ...DEPLOY_REGRESSION_REASONS,
] as const;
export type DeployUncheckedReason = (typeof DEPLOY_UNCHECKED_REASONS)[number];
export type DeployUncertainReason = (typeof DEPLOY_UNCERTAIN_REASONS)[number];
export type DeployRegressionReason = (typeof DEPLOY_REGRESSION_REASONS)[number];
export type DeployCheckReason = (typeof DEPLOY_CHECK_REASONS)[number];

export const DEPLOY_WATCH_HOURS = [1, 4, 24] as const;
export type DeployWatchHours = (typeof DEPLOY_WATCH_HOURS)[number];
export const DEFAULT_DEPLOY_WATCH_HOURS: DeployWatchHours = 4;
export const DEFAULT_DEPLOY_ENVIRONMENT = 'production';
export const DEPLOY_MIN_SESSIONS = 500;

export interface DeployTraffic {
  from: IsoDate;
  to: IsoDate;
  sessions: number;
  errored: number;
}

export interface DeployNewIssue {
  id: string;
  shortId: string | null;
  title: string;
  events: number;
  url: string;
}

export interface DeployNewIssues {
  count: number;
  more: boolean;
  top: DeployNewIssue[];
}

export interface DeployFigures {
  before: DeployTraffic;
  after: DeployTraffic;
  newIssues: DeployNewIssues;
  otherReleases: string[];
}

export interface DeployCheck {
  id: Id | null;
  runId: Id;
  repo: string;
  number: number;
  url: string;
  state: DeployCheckState;
  reason: DeployCheckReason | null;
  environment: string | null;
  sentryProject: string | null;
  release: { version: string; url: string; commits: number | null; deployedAt: IsoDate } | null;
  until: IsoDate | null;
  figures: DeployFigures | null;
  handled: { at: IsoDate; byName: string | null; taskId: Id | null } | null;
}

const trafficSchema = z.object({ from: isoDateSchema, to: isoDateSchema, sessions: z.number(), errored: z.number() });

export const deployFiguresSchema = conforms<DeployFigures>()(
  z.object({
    before: trafficSchema,
    after: trafficSchema,
    newIssues: z.object({
      count: z.number(),
      more: z.boolean(),
      top: z.array(z.object({ id: z.string(), shortId: z.string().nullable(), title: z.string(), events: z.number(), url: httpUrlSchema })),
    }),
    otherReleases: z.array(z.string()),
  }),
);

export const deployCheckSchema = conforms<DeployCheck>()(
  z.object({
    id: idSchema.nullable(),
    runId: idSchema,
    repo: z.string(),
    number: z.number().int(),
    url: httpUrlSchema,
    state: tolerantEnum(DEPLOY_CHECK_STATES, 'uncertain'),
    reason: tolerantEnum(DEPLOY_CHECK_REASONS, null).nullable(),
    environment: z.string().nullable(),
    sentryProject: z.string().nullable(),
    release: z.object({ version: z.string(), url: httpUrlSchema, commits: z.number().nullable(), deployedAt: isoDateSchema }).nullable(),
    until: isoDateSchema.nullable(),
    figures: deployFiguresSchema.nullable(),
    handled: z.object({ at: isoDateSchema, byName: z.string().nullable(), taskId: idSchema.nullable() }).nullable(),
  }),
);

export const deployChecksResponseSchema = z.object({ checks: z.array(deployCheckSchema) });

export const deployFixTaskResponseSchema = z.object({ taskId: idSchema, reused: z.boolean() });
export type DeployFixTaskResponse = z.infer<typeof deployFixTaskResponseSchema>;

export interface DeployCheckSettings {
  on: boolean;
  environment: string;
  hours: DeployWatchHours;
}

const settingsShape = {
  on: z.boolean(),
  environment: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\s/\\"*,]+$/, 'A Sentry environment name has no spaces, slashes, quotes, commas or asterisks'),
  hours: z.union(DEPLOY_WATCH_HOURS.map((h) => z.literal(h))),
};

export const deployCheckSettingsBodySchema = conforms<DeployCheckSettings>()(z.object(settingsShape));

export interface DeployCheckSettingsView {
  settings: DeployCheckSettings;
  sentryConnected: boolean;
  sentryProjects: string[];
  canChange: boolean;
}

export const deployCheckSettingsViewSchema = conforms<DeployCheckSettingsView>()(
  z.object({
    settings: z.object({ ...settingsShape, environment: z.string() }),
    sentryConnected: z.boolean(),
    sentryProjects: z.array(z.string()),
    canChange: z.boolean(),
  }),
);
