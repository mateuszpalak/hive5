import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  agentChainSettingsResponseSchema,
  autonomyUpdateResponseSchema,
  autonomyViewSchema,
  egressOrgResponseSchema,
  egressSettingsResponseSchema,
  errorMessage,
  workflowGateRulesResponseSchema,
  workflowGateRulesRowResponseSchema,
  type Id,
} from '@hive/contracts';
import { api, useModuleEnabled, useSession } from '@/shell';
import { autonomyKeys } from '../autonomy';
import { egressKeys } from '../egress';
import { limitKeys } from '../limit-guard';
import {
  applyPreset,
  autonomyBody,
  changedParts,
  currentValues,
  followOthers,
  gateRulesBody,
  networkBody,
  rowsOf,
  targetFrom,
  whatSavingSets,
  type SafetyPart,
  type SafetyRow,
  type SafetySnapshot,
  type SafetyTarget,
} from './model';
import { SAFETY_PRESETS, type PresetId } from './presets';

export type SafetyChoice = PresetId | 'custom';

export interface SaveFailure {
  part: SafetyPart | null;
  detail: string;
}

const READ: { readonly [P in SafetyPart]: () => Promise<SafetySnapshot[P]> } = {
  autonomy: () => api.get('/api/agents/autonomy', autonomyViewSchema),
  brake: async () => (await api.get('/api/agents/chain-settings', agentChainSettingsResponseSchema)).settings,
  network: () => api.get('/api/agents/egress', egressSettingsResponseSchema),
  gates: () => api.get('/api/workflows/gate-rules', workflowGateRulesResponseSchema),
};

async function readAll(gatesOn: boolean): Promise<SafetySnapshot> {
  const [autonomy, brake, network, gates] = await Promise.all([READ.autonomy(), READ.brake(), READ.network(), gatesOn ? READ.gates() : null]);
  return { autonomy, brake, network, gates };
}

async function readPart(part: SafetyPart, known: SafetySnapshot): Promise<SafetySnapshot> {
  return { ...known, [part]: await READ[part]() };
}

async function writePart(part: SafetyPart, orgId: Id, known: SafetySnapshot, target: SafetyTarget): Promise<SafetySnapshot> {
  switch (part) {
    case 'autonomy':
      return { ...known, autonomy: (await api.put('/api/agents/autonomy', autonomyBody(orgId, target), autonomyUpdateResponseSchema)).view };
    case 'brake': {
      const { maxRuns, maxFiveHourPercent } = target;
      return { ...known, brake: (await api.put('/api/agents/chain-settings', { org: { maxRuns, maxFiveHourPercent } }, agentChainSettingsResponseSchema)).settings };
    }
    case 'network': {
      const { org } = await api.put('/api/agents/egress', networkBody(known.network.org, target), egressOrgResponseSchema);
      return { ...known, network: { ...known.network, org, updatedAt: new Date().toISOString() } };
    }
    case 'gates': {
      if (!known.gates) return known;
      const { rules } = await api.put('/api/workflows/gate-rules/org', { rules: gateRulesBody(known.gates.org?.rules, target) }, workflowGateRulesRowResponseSchema);
      return { ...known, gates: { ...known.gates, org: rules } };
    }
  }
}

function useRefreshPanels() {
  const qc = useQueryClient();
  const { org } = useSession();
  return () => {
    for (const queryKey of [autonomyKeys.all, limitKeys.chainSettings(org.id), egressKeys.settings(org.id), ['workflows', 'gate-rules', org.id]]) void qc.invalidateQueries({ queryKey });
  };
}

export function useSafetySetup() {
  const { org } = useSession();
  const gatesOn = useModuleEnabled('workflows');
  const refreshPanels = useRefreshPanels();
  const [snapshot, setSnapshot] = useState<SafetySnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState<SafetyChoice | null>(null);
  const [startedFrom, setStartedFrom] = useState<SafetyChoice | null>(null);
  const [draft, setDraft] = useState<SafetyTarget | null>(null);
  const [saved, setSaved] = useState<Partial<Record<SafetyPart, SafetyRow[]>>>({});
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [changedByOthers, setChangedByOthers] = useState<readonly SafetyPart[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    readAll(gatesOn).then(setSnapshot, (err: unknown) => setLoadError(errorMessage(err)));
  }, [gatesOn]);
  useEffect(load, [load]);

  const current = snapshot && currentValues(snapshot);
  const target = current && draft && whatSavingSets(current, draft);
  const pending = current && target ? changedParts(current, target) : [];

  const start = () => {
    if (!current || !choice || choice === startedFrom) return;
    setDraft(choice === 'custom' ? targetFrom(current) : applyPreset(current, SAFETY_PRESETS[choice], snapshot.gates !== null));
    setStartedFrom(choice);
    setChangedByOthers([]);
    setFailure(null);
  };

  const save = async (): Promise<boolean> => {
    if (!snapshot || !target) return false;
    setBusy(true);
    setFailure(null);
    setChangedByOthers([]);
    let known = snapshot;
    let part: SafetyPart | null = null;
    const othersChanged = (fresh: SafetySnapshot): boolean => {
      const followed = followOthers(currentValues(known), currentValues(fresh), target);
      known = fresh;
      if (!followed.parts.length) return false;
      setDraft(followed.target);
      setChangedByOthers(followed.parts);
      setSaved((done) => Object.fromEntries(Object.entries(done).filter(([id]) => !followed.parts.some((p) => p === id))));
      return true;
    };
    try {
      if (othersChanged(await readAll(gatesOn))) return false;
      for (part of pending) {
        if (othersChanged(await readPart(part, known))) return false;
        const rows = rowsOf(part, currentValues(snapshot), target);
        if (changedParts(currentValues(known), target).includes(part)) known = await writePart(part, org.id, known, target);
        const done = part;
        setSaved((all) => ({ ...all, [done]: rows }));
      }
      return true;
    } catch (err) {
      setFailure({ part, detail: errorMessage(err) });
      return false;
    } finally {
      setSnapshot(known);
      setBusy(false);
      refreshPanels();
    }
  };

  return {
    snapshot,
    loadError,
    load,
    choice,
    choose: setChoice,
    start,
    current,
    target,
    pending,
    saved,
    failure,
    changedByOthers,
    busy,
    change: (values: Partial<SafetyTarget>) => setDraft((d) => d && { ...d, ...values }),
    save,
  };
}

export type SafetySetup = ReturnType<typeof useSafetySetup>;
