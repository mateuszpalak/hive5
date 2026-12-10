import { z } from 'zod';

export type ModuleEnv = Readonly<Record<string, string>>;

export const envString = z.string().optional();

export const envCsv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

export const envOffWhenZero = z
  .string()
  .optional()
  .transform((v) => v !== '0');

export const envPositiveMs = z
  .string()
  .optional()
  .transform((v) => {
    const n = Number(v ?? '');
    return Number.isFinite(n) && n > 0 ? n : null;
  });

export const envMsAtLeast = (min: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min ? n : null;
    });

const SECRET_NAME_RE = /(TOKEN|SECRET|PASSWORD|AUTH_KEY)$/;

export function moduleEnvOf(env: NodeJS.ProcessEnv, exclude: readonly string[]): ModuleEnv {
  return Object.fromEntries(Object.entries(env).flatMap(([k, v]) => (v !== undefined && /^HIVE5?_/.test(k) && !SECRET_NAME_RE.test(k) && !exclude.includes(k) ? [[k, v]] : [])));
}

export function parseModuleSettings(moduleId: string, schema: z.ZodType | undefined, env: ModuleEnv): unknown {
  if (!schema) return {};
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration (.env) for module "${moduleId}": ${issues}`);
  }
  return parsed.data;
}
