import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { CHANNEL_TEMPLATE_KIND, templateVariables, type ChannelTemplateSpec } from '@hive/contracts';
import { parseManifest, type Manifest } from '@hive/plugin-sdk';
import { hashPluginDir, IntegrityError, MANIFEST_FILE } from '@hive/plugin-sdk/node';

export { channelTemplateManifestSchema, type ChannelTemplateManifest } from '@hive/plugin-sdk';

export type CatalogManifest = Manifest;

export function isChannelTemplateRaw(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && (raw as { kind?: unknown }).kind === CHANNEL_TEMPLATE_KIND;
}

export function parseCatalogManifest(raw: unknown): CatalogManifest {
  return parseManifest(raw);
}

export function safeParseCatalogManifest(raw: unknown): { success: true; data: CatalogManifest } | { success: false; error: z.ZodError } {
  try {
    return { success: true, data: parseManifest(raw) };
  } catch (err) {
    if (err instanceof z.ZodError) return { success: false, error: err };
    throw err;
  }
}

export async function readVerifiedCatalogManifest(dir: string): Promise<{ manifest: CatalogManifest; raw: unknown; sha256: string }> {
  const raw: unknown = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8'));
  const manifest = parseCatalogManifest(raw);
  const sha256 = await hashPluginDir(dir);
  if (manifest.sha256 && manifest.sha256 !== sha256) throw new IntegrityError(dir, manifest.sha256, sha256);
  return { manifest, raw, sha256 };
}

export const BUILTIN_TEMPLATE_VARIABLES = ['name', 'date', 'owner', 'creator', 'project', 'channel'] as const;

export function channelTemplateProblems(spec: ChannelTemplateSpec, canvasText: string | null): string[] {
  const problems: string[] = [];
  const declared = new Set<string>([...BUILTIN_TEMPLATE_VARIABLES, ...spec.variables.map((v) => v.key)]);
  const keys = spec.variables.map((v) => v.key);
  if (new Set(keys).size !== keys.length) problems.push('Duplicate template variables');
  for (const v of templateVariables(spec.namePattern)) {
    if (v === 'channel') problems.push('The name pattern cannot use {{channel}}');
    else if (!declared.has(v)) problems.push(`Unknown variable {{${v}}} in the name pattern`);
  }
  for (const v of templateVariables(spec.topic)) if (!declared.has(v)) problems.push(`Unknown variable {{${v}}} in the channel topic`);
  if (spec.canvas) {
    if (spec.canvas.entry && spec.canvas.body !== undefined) problems.push('Starting document: give body or entry, not both');
    if (spec.canvas.entry && canvasText === null) problems.push(`Missing file ${spec.canvas.entry}`);
    const text = `${spec.canvas.title}\n${canvasText ?? spec.canvas.body ?? ''}`;
    for (const v of templateVariables(text)) if (!declared.has(v)) problems.push(`Unknown variable {{${v}}} in the starting document`);
  }
  return [...new Set(problems)];
}
