import { READING_STEPS, type ReadingStep, type ResultFileDiff } from '@hive/contracts';
import { isDatabasePath, routineGroup } from './review-rules.ts';

const SCREEN_PATH = /\.(tsx|jsx|vue|svelte|html?|astro)$/i;
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g;
const DOTTED_IMPORT = /^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.]+)|use\s+(?:crate::)?([\w:]+))/;
const EXTENSION = /\.[a-z0-9]+$/i;
const INDEX_FILE = /\/(index|mod|__init__)$/;

const withoutExtension = (path: string): string => path.replace(EXTENSION, '').replace(INDEX_FILE, '');

function joined(fromPath: string, relative: string): string {
  const parts = fromPath.split('/').slice(0, -1);
  for (const part of relative.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function importedNames(file: ResultFileDiff): string[] {
  const lines = file.hunks.flatMap((h) => h.lines).filter((l) => l.kind !== 'del');
  return lines.flatMap(({ text }) => {
    const quoted = [...text.matchAll(IMPORT_SPEC)].map((m) => m[1]!);
    if (quoted.length) return quoted.map((spec) => (spec.startsWith('.') ? joined(file.path, spec) : spec.replace(/^[@~]\//, '')));
    const dotted = DOTTED_IMPORT.exec(text);
    const name = dotted?.[1] ?? dotted?.[2] ?? dotted?.[3];
    return name ? [name.replace(/::|\./g, '/')] : [];
  });
}

function importsBetween(files: readonly ResultFileDiff[]): Map<string, Set<string>> {
  const targets = files.map((f) => ({ path: f.path, bare: withoutExtension(f.path) }));
  return new Map(
    files.map((file) => {
      const wanted = importedNames(file).map(withoutExtension);
      const found = targets.filter((t) => t.path !== file.path && wanted.some((name) => name !== '' && (t.bare === name || t.bare.endsWith(`/${name}`))));
      return [file.path, new Set(found.map((t) => t.path))];
    }),
  );
}

function dependenciesFirst(paths: readonly string[], imports: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const wanted = new Set(paths);
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (path: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    for (const dependency of [...(imports.get(path) ?? [])].sort()) if (wanted.has(dependency)) visit(dependency);
    ordered.push(path);
  };
  for (const path of [...paths].sort()) visit(path);
  return ordered;
}

export function readingOrder(files: readonly ResultFileDiff[]): { step: ReadingStep; paths: string[] }[] {
  const imports = importsBetween(files);
  const used = new Set([...imports.values()].flatMap((paths) => [...paths]));
  const stepOf = ({ path }: ResultFileDiff): ReadingStep => {
    const group = routineGroup(path);
    if (group === 'tests') return 'tests';
    if (isDatabasePath(path)) return 'data';
    if (group !== 'code') return group;
    if (SCREEN_PATH.test(path)) return 'screens';
    return used.has(path) && imports.get(path)!.size === 0 ? 'base' : 'code';
  };
  const steps = new Map<ReadingStep, string[]>();
  for (const file of files) steps.set(stepOf(file), [...(steps.get(stepOf(file)) ?? []), file.path]);
  return READING_STEPS.flatMap((step) => (steps.has(step) ? [{ step, paths: dependenciesFirst(steps.get(step)!, imports) }] : []));
}
