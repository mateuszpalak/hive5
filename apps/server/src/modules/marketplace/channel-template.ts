import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { CHANNEL_TEMPLATE_KIND, templateVariables, type ChannelTemplateSpec } from '@hive/contracts';
import { parseManifest, type Manifest } from '@hive/plugin-sdk';
import { hashPluginDir, IntegrityError, MANIFEST_FILE } from '@hive/plugin-sdk/node';

/**
 * PLAN §15.1 p.10 — marketplace kind `channel-template`.
 *
 * The manifest schema lives in @hive/plugin-sdk (`channelTemplateManifestSchema`, part of
 * `manifestSchema`); these helpers keep the marketplace's names for it. Layout:
 * catalog/channel-templates/<slug>/<version>/manifest.json (+ CANVAS.md when
 * `channelTemplate.canvas.entry` is set). Same versioning and SHA-256 rules as every other kind.
 */

export { channelTemplateManifestSchema, type ChannelTemplateManifest } from '@hive/plugin-sdk';

/** Every manifest the marketplace module handles. */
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

/** `readVerifiedManifest` for every catalog kind (manifest + SHA-256 of the other files). */
export async function readVerifiedCatalogManifest(dir: string): Promise<{ manifest: CatalogManifest; raw: unknown; sha256: string }> {
  const raw: unknown = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8'));
  const manifest = parseCatalogManifest(raw);
  const sha256 = await hashPluginDir(dir);
  if (manifest.sha256 && manifest.sha256 !== sha256) throw new IntegrityError(dir, manifest.sha256, sha256);
  return { manifest, raw, sha256 };
}

/**
 * Variables every template can use without declaring them:
 * - name    — what the person typed as the channel's subject („Awaria płatności”)
 * - date    — today, YYYY-MM-DD
 * - owner / creator — who creates the channel
 * - project — the selected project's name
 * - channel — the final channel name (available in the canvas and topic, not in the name pattern)
 */
export const BUILTIN_TEMPLATE_VARIABLES = ['name', 'date', 'owner', 'creator', 'project', 'channel'] as const;

/** Problems of a template spec (unknown variables, missing canvas file …) in Polish; [] = valid. */
export function channelTemplateProblems(spec: ChannelTemplateSpec, canvasText: string | null): string[] {
  const problems: string[] = [];
  const declared = new Set<string>([...BUILTIN_TEMPLATE_VARIABLES, ...spec.variables.map((v) => v.key)]);
  const keys = spec.variables.map((v) => v.key);
  if (new Set(keys).size !== keys.length) problems.push('Zduplikowane zmienne szablonu');
  for (const v of templateVariables(spec.namePattern)) {
    if (v === 'channel') problems.push('Wzorzec nazwy nie może używać {{channel}}');
    else if (!declared.has(v)) problems.push(`Nieznana zmienna {{${v}}} we wzorcu nazwy`);
  }
  for (const v of templateVariables(spec.topic)) if (!declared.has(v)) problems.push(`Nieznana zmienna {{${v}}} w temacie kanału`);
  if (spec.canvas) {
    if (spec.canvas.entry && spec.canvas.body !== undefined) problems.push('Dokument startowy: podaj body albo entry, nie oba');
    if (spec.canvas.entry && canvasText === null) problems.push(`Brak pliku ${spec.canvas.entry}`);
    const text = `${spec.canvas.title}\n${canvasText ?? spec.canvas.body ?? ''}`;
    for (const v of templateVariables(text)) if (!declared.has(v)) problems.push(`Nieznana zmienna {{${v}}} w dokumencie startowym`);
  }
  return [...new Set(problems)];
}
