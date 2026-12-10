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
// PLQ-639 (D86): which module registered each contribution, so a module switched off in the org drops out
let providesOwner: Partial<Record<ModuleProvidesKey, string>> = {};
let factsOwner: Partial<Record<keyof OnboardingFactSources, string>> = {};
const sourceOwner = new WeakMap<PaletteSource, string>();

/** Collect the contributions of all modules; the first module (by id) wins a key and a duplicate is reported. */
export function registerModuleContributions(modules: readonly WebModule[]): void {
  const nextProvides: Partial<Record<ModuleProvidesKey, unknown>> = {};
  const nextFacts: Partial<Record<keyof OnboardingFactSources, unknown>> = {};
  const nextSources: PaletteSource[] = [];
  const nextProvidesOwner: Partial<Record<ModuleProvidesKey, string>> = {};
  const nextFactsOwner: Partial<Record<keyof OnboardingFactSources, string>> = {};
  for (const m of modules) {
    for (const [key, value] of Object.entries(m.provides ?? {}) as [ModuleProvidesKey, unknown][]) {
      if (value === undefined) continue;
      if (key in nextProvides) console.warn(`[hive] module ${m.id} provides "${key}" again; the first provider is kept`);
      else {
        nextProvides[key] = value;
        nextProvidesOwner[key] = m.id;
      }
    }
    for (const [key, value] of Object.entries(m.onboardingFacts ?? {}) as [keyof OnboardingFactSources, unknown][]) {
      if (value === undefined) continue;
      if (key in nextFacts) console.warn(`[hive] module ${m.id} reads the onboarding fact "${key}" again; the first reader is kept`);
      else {
        nextFacts[key] = value;
        nextFactsOwner[key] = m.id;
      }
    }
    for (const source of m.paletteSources ?? []) {
      nextSources.push(source);
      sourceOwner.set(source, m.id);
    }
  }
  provides = nextProvides as Partial<ModuleProvides>;
  facts = nextFacts as Partial<OnboardingFactSources>;
  sources = nextSources;
  providesOwner = nextProvidesOwner;
  factsOwner = nextFactsOwner;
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

/** PLQ-639 (D86): the module that provides `key` (undefined: nobody) */
export function providerOf(key: ModuleProvidesKey): string | undefined {
  return providesOwner[key];
}

/** PLQ-639 (D86): the module of a palette source */
export function paletteSourceModule(source: PaletteSource): string | undefined {
  return sourceOwner.get(source);
}

/** PLQ-639 (D86): the module that reads an onboarding fact */
export function onboardingFactModule(key: keyof OnboardingFactSources): string | undefined {
  return factsOwner[key];
}
