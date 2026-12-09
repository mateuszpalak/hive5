import type { ModuleProvides, ModuleProvidesKey, OnboardingFactSources, PaletteSource, WebModule } from '../module-api';

/**
 * PLQ-635 (PLQ-624): what modules contribute besides slots: components, hooks and actions for the
 * shell and other modules (`WebModule.provides`), ⌘K palette sources (`paletteSources`) and the
 * onboarding fact readers (`onboardingFacts`). Filled once by src/app/modules.ts at startup (this
 * file must not import it: import cycle with the globbed modules), so a hook read from here is the
 * same function on every render. Nothing registered (a module is not installed, or a unit test that
 * renders one module alone): the facades in app/module-provided.tsx fall back quietly.
 */

let provides: Partial<ModuleProvides> = {};
let sources: PaletteSource[] = [];
let facts: Partial<OnboardingFactSources> = {};

/** Collect the contributions of all modules; the first module (by id) wins a key and a duplicate is reported. */
export function registerModuleContributions(modules: readonly WebModule[]): void {
  const nextProvides: Partial<Record<ModuleProvidesKey, unknown>> = {};
  const nextFacts: Partial<Record<keyof OnboardingFactSources, unknown>> = {};
  const nextSources: PaletteSource[] = [];
  for (const m of modules) {
    for (const [key, value] of Object.entries(m.provides ?? {}) as [ModuleProvidesKey, unknown][]) {
      if (value === undefined) continue;
      if (key in nextProvides) console.warn(`[hive] module ${m.id} provides "${key}" again; the first provider is kept`);
      else nextProvides[key] = value;
    }
    for (const [key, value] of Object.entries(m.onboardingFacts ?? {}) as [keyof OnboardingFactSources, unknown][]) {
      if (value === undefined) continue;
      if (key in nextFacts) console.warn(`[hive] module ${m.id} reads the onboarding fact "${key}" again; the first reader is kept`);
      else nextFacts[key] = value;
    }
    nextSources.push(...(m.paletteSources ?? []));
  }
  provides = nextProvides as Partial<ModuleProvides>;
  facts = nextFacts as Partial<OnboardingFactSources>;
  sources = nextSources;
}

/** The implementation a module provides for `key`, or undefined when no installed module does. */
export function provided<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  return provides[key];
}

/** The palette sources of one palette mode, in module order (fixed after startup). */
export function paletteSources(mode: 'search' | 'new-message'): readonly PaletteSource[] {
  return sources.filter((s) => (s.mode ?? 'search') === mode);
}

/** The reader of one onboarding fact, or undefined when no installed module reads it. */
export function onboardingFactSource<K extends keyof OnboardingFactSources>(key: K): OnboardingFactSources[K] | undefined {
  return facts[key];
}
