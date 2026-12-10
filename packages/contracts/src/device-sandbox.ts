import { z } from 'zod';
import type { RunnerJobSandbox } from './runner-jobs.ts';

export type DeviceSandboxKind = 'bwrap' | 'seatbelt' | 'none';

export interface DeviceSandboxStatus {
  kind: DeviceSandboxKind;
  reason: string | null;
}

export const deviceSandboxStatusSchema = z.object({
  kind: z.enum(['bwrap', 'seatbelt', 'none']),
  reason: z.string().max(500).nullable().optional(),
});

export interface DeviceSandboxPath {
  path: string;
  access: 'read' | 'write';
}

export interface DeviceSandboxSettings {
  enabled: boolean;
  paths: DeviceSandboxPath[];
}

export const DEFAULT_DEVICE_SANDBOX: DeviceSandboxSettings = { enabled: true, paths: [] };
export const MAX_DEVICE_SANDBOX_PATHS = 32;

export type SandboxPathProblem = 'empty' | 'too_long' | 'control' | 'absolute' | 'root' | 'home' | 'dots';

export function sandboxPathProblem(raw: string): SandboxPathProblem | null {
  const path = normalizeSandboxPath(raw);
  if (!path) return 'empty';
  if (path.length > 1024) return 'too_long';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'control';
  if (path === '~') return 'home';
  if (!path.startsWith('/') && !path.startsWith('~/')) return 'absolute';
  if (path === '/') return 'root';
  if (path.split('/').some((part) => part === '.' || part === '..')) return 'dots';
  return null;
}

export function normalizeSandboxPath(raw: string): string {
  const t = raw.trim();
  if (t === '/' || t === '~') return t;
  return t.replace(/\/+$/, '') || (t ? '/' : '');
}

export const SENSITIVE_SANDBOX_PATHS = ['~/.ssh', '~/.aws', '~/.gnupg', '~/.kube', '~/.docker', '~/.config/gcloud', '~/.azure', '~/Library/Keychains'] as const;

export function isSensitiveSandboxPath(raw: string): boolean {
  const path = normalizeSandboxPath(raw);
  return SENSITIVE_SANDBOX_PATHS.some((s) => path === s || path.startsWith(`${s}/`) || s.startsWith(`${path}/`));
}

export const deviceSandboxPathSchema = z
  .object({ path: z.string().max(1100), access: z.enum(['read', 'write']) })
  .transform((p) => ({ path: normalizeSandboxPath(p.path), access: p.access }))
  .refine((p) => sandboxPathProblem(p.path) === null, { message: 'Invalid sandbox path' });

export const deviceSandboxSettingsSchema = z
  .object({ enabled: z.boolean(), paths: z.array(deviceSandboxPathSchema).max(MAX_DEVICE_SANDBOX_PATHS) })
  .refine((s) => new Set(s.paths.map((p) => `${p.access}:${p.path}`)).size === s.paths.length, { message: 'Duplicate sandbox path' });

export function runnerJobSandbox(settings: DeviceSandboxSettings): RunnerJobSandbox {
  return {
    enabled: settings.enabled,
    readPaths: settings.paths.filter((p) => p.access === 'read').map((p) => p.path),
    writePaths: settings.paths.filter((p) => p.access === 'write').map((p) => p.path),
  };
}
