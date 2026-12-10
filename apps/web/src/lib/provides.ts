import type { ModuleProvides, ModuleProvidesKey, OnboardingFactSources, PaletteSource, WebModule } from '../module-api';

let provides: Partial<ModuleProvides> = {};
let sources: PaletteSource[] = [];
let facts: Partial<OnboardingFactSources> = {};
let providesOwner: Partial<Record<ModuleProvidesKey, string>> = {};
let factsOwner: Partial<Record<keyof OnboardingFactSources, string>> = {};
const sourceOwner = new WeakMap<PaletteSource, string>();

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

export function provided<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  return provides[key];
}

export function paletteSources(mode: 'search' | 'new-message'): readonly PaletteSource[] {
  return sources.filter((s) => (s.mode ?? 'search') === mode);
}

export function onboardingFactSource<K extends keyof OnboardingFactSources>(key: K): OnboardingFactSources[K] | undefined {
  return facts[key];
}

export function providerOf(key: ModuleProvidesKey): string | undefined {
  return providesOwner[key];
}

export function paletteSourceModule(source: PaletteSource): string | undefined {
  return sourceOwner.get(source);
}

export function onboardingFactModule(key: keyof OnboardingFactSources): string | undefined {
  return factsOwner[key];
}
