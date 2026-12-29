import { errorMessage } from '@hive/contracts';
import { useRef, useState } from 'react';
import { useSession } from '@/shell';
import { useAddProjectRepo, useOrgRepos, useSaveIntegration, useSetPolling, useSetSentryProject, useTestIntegration } from '../api';
import { githubRepoRows, legacySentryRows, sentryMappingRows } from '../integration-logic';
import type { IntegrationSummary } from '../types';
import { connectMessages } from './connect.messages';
import {
  connectionErrors,
  connectionPatch,
  isLocalAddress,
  isMappingValue,
  newWebhookSecret,
  repositoryBody,
  storedConnection,
  WEBHOOK_SECRET_KEY,
  type ConnectionDraft,
  type ConnectSlug,
} from './services';

export type EventsWay = 'webhook' | 'polling';
export type SavedPart = 'token' | 'projects' | 'events';

export interface TestOutcome {
  ok: boolean;
  message: string;
}

const { t } = connectMessages;

function suggestedWay(integration: IntegrationSummary): EventsWay {
  const mode = integration.delivery?.mode ?? 'none';
  if (mode === 'polling') return 'polling';
  if (mode !== 'none') return 'webhook';
  return integration.delivery?.polling.supported && isLocalAddress(integration.webhookUrl) ? 'polling' : 'webhook';
}

function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const attempt = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      return true;
    } catch (err) {
      setFailure(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, attempt, forget: () => setFailure(null) };
}

function useMapping(slug: ConnectSlug, integration: IntegrationSummary) {
  const { projects, project } = useSession();
  const repos = useOrgRepos();
  const [chosen, setChosen] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const projectId = projects.find((p) => p.id === (chosen ?? project?.id))?.id ?? projects[0]?.id ?? '';
  const sentry = projects.find((p) => p.id === projectId)?.settings.sentryProject;
  const stored = slug === 'sentry' && typeof sentry === 'string' ? sentry : '';
  const value = typed ?? stored;
  const github = githubRepoRows(repos.data ?? [], projects);
  return {
    projects,
    loading: repos.isLoading,
    projectId,
    stored,
    value,
    changed: typed !== null && typed.trim() !== stored,
    github,
    sentry: sentryMappingRows(legacySentryRows(integration.settings), repos.data ?? [], projects),
    choose: (id: string) => {
      setChosen(id);
      if (slug === 'sentry') setTyped(null);
    },
    type: setTyped,
    clear: () => setTyped(null),
    alreadyThere: github.some((r) => r.projectId === projectId && r.repo.toLowerCase() === value.trim().toLowerCase()),
  };
}

export type ConnectMapping = ReturnType<typeof useMapping>;

function useConnectionTest(slug: ConnectSlug) {
  const testSettings = useTestIntegration();
  const [tested, setTested] = useState<TestOutcome | null>(null);
  const testNumber = useRef(0);
  const forgetTest = () => {
    testNumber.current += 1;
    setTested(null);
  };
  const runTest = async (settings?: Record<string, string>): Promise<boolean> => {
    forgetTest();
    const number = testNumber.current;
    const outcome = await testSettings.mutateAsync({ slug, ...(settings ? { settings } : {}) }).catch((err: unknown) => ({ ok: false, message: errorMessage(err) }));
    if (number === testNumber.current) setTested(outcome);
    return outcome.ok;
  };
  return { tested, testing: testSettings.isPending, forgetTest, runTest };
}

type Attempt = ReturnType<typeof useAttempt>['attempt'];

function useEvents(slug: ConnectSlug, integration: IntegrationSummary, attempt: Attempt, onSaved: () => void) {
  const saveSettings = useSaveIntegration();
  const setPolling = useSetPolling();
  const [way, setWay] = useState<EventsWay>(() => suggestedWay(integration));
  const [interval, setIntervalSeconds] = useState<number | null>(null);
  const [typedSecret, setSecret] = useState<string | null>(null);
  const [generated] = useState(newWebhookSecret);
  const [lastBeforeSecret, setLastBeforeSecret] = useState<string | null>(null);

  const polling = integration.delivery?.polling;
  const lastDelivery = integration.delivery?.webhook.lastAt ?? null;
  const secretSaved = integration.secrets[WEBHOOK_SECRET_KEY] === true;
  const secret = typedSecret ?? (slug === 'github' && !secretSaved ? generated : '');
  const secretTouched = typedSecret !== null && typedSecret.trim() !== '';
  const intervalSeconds = interval ?? polling?.intervalSeconds ?? 0;
  const pollingChanged = !polling?.enabled || polling.intervalSeconds !== intervalSeconds;

  const saveSecret = async (): Promise<boolean> => {
    if (!secret.trim()) return true;
    return attempt(async () => {
      setLastBeforeSecret(lastDelivery);
      await saveSettings.mutateAsync({ slug, settings: { [WEBHOOK_SECRET_KEY]: secret.trim() } });
      setSecret(null);
      onSaved();
    });
  };
  const savePolling = async (): Promise<boolean> => {
    if (!pollingChanged) return true;
    return attempt(async () => {
      await setPolling.mutateAsync({ slug, enabled: true, intervalSeconds });
      onSaved();
    });
  };

  return {
    way,
    setWay,
    intervalSeconds,
    setIntervalSeconds,
    pollingChanged,
    secret,
    secretSaved,
    secretTouched,
    setSecret,
    lastDelivery,
    arrived: secretSaved && !secretTouched && lastDelivery !== null && lastDelivery !== lastBeforeSecret,
    saveSecret,
    savePolling,
  };
}

function useMappingSave(slug: ConnectSlug, integration: IntegrationSummary, attempt: Attempt, onSaved: () => void) {
  const addRepo = useAddProjectRepo();
  const setSentryProject = useSetSentryProject();
  const mapping = useMapping(slug, integration);
  const [checked, setChecked] = useState(false);
  const value = mapping.value.trim();

  const saveMapping = async (): Promise<'saved' | 'nothing' | 'failed'> => {
    if (!mapping.changed || (slug === 'github' && !value)) return 'nothing';
    setChecked(true);
    if (value && (!isMappingValue(slug, value) || mapping.alreadyThere)) return 'failed';
    const done = await attempt(async () => {
      if (slug === 'github') await addRepo.mutateAsync({ projectId: mapping.projectId, body: repositoryBody(value, storedConnection(slug, integration).url) });
      else await setSentryProject.mutateAsync({ projectId: mapping.projectId, sentryProject: value });
      mapping.clear();
      setChecked(false);
      onSaved();
    });
    return done ? 'saved' : 'failed';
  };

  const mappingError = () => {
    if (!checked || !mapping.changed || !value) return null;
    if (!isMappingValue(slug, value)) return t(`projects.error.${slug}`);
    return mapping.alreadyThere ? t('projects.error.there') : null;
  };
  return { mapping, mappingError: mappingError(), saveMapping };
}

export function useConnect(slug: ConnectSlug, integration: IntegrationSummary) {
  const saveSettings = useSaveIntegration();
  const { busy, failure, attempt, forget } = useAttempt();
  const { tested, testing, forgetTest, runTest } = useConnectionTest(slug);
  const [saved, setSaved] = useState<ReadonlySet<SavedPart>>(new Set());
  const markSaved = (part: SavedPart) => setSaved((before) => new Set(before).add(part));
  const events = useEvents(slug, integration, attempt, () => markSaved('events'));
  const { mapping, mappingError, saveMapping } = useMappingSave(slug, integration, attempt, () => markSaved('projects'));
  const [edits, setEdits] = useState<Partial<ConnectionDraft>>({});
  const [checked, setChecked] = useState(false);

  const stored = storedConnection(slug, integration);
  const draft: ConnectionDraft = { ...stored, ...edits };
  const patch = connectionPatch(slug, integration, draft);
  const errors = connectionErrors(slug, integration, draft);
  const isOn = integration.configured && integration.enabled;
  const changed = Object.keys(patch).length > 0;

  const saveConnection = async (): Promise<boolean> => {
    if (!changed && isOn) return true;
    return attempt(async () => {
      await saveSettings.mutateAsync({ slug, ...(isOn ? {} : { enabled: true }), settings: patch });
      setEdits({});
      markSaved('token');
    });
  };
  const saveMappingAndTest = async (): Promise<boolean> => {
    const outcome = await saveMapping();
    return outcome === 'saved' && slug === 'github' ? runTest() : outcome !== 'failed';
  };

  return {
    ...events,
    slug,
    integration,
    draft,
    stored,
    errors: checked ? errors : {},
    changed,
    isOn,
    tested,
    testing,
    busy,
    failure,
    forget,
    saved,
    mapping,
    mappingError,
    unsaved: changed || mapping.changed || events.secretTouched,
    edit: (change: Partial<ConnectionDraft>) => {
      setEdits((before) => ({ ...before, ...change }));
      forgetTest();
    },
    discard: () => {
      setEdits({});
      events.setSecret(null);
      mapping.clear();
    },
    checkConnection: () => {
      setChecked(true);
      return Object.keys(errors).length === 0;
    },
    testConnection: () => runTest(patch),
    saveConnection,
    saveMapping: saveMappingAndTest,
  };
}

export type Connect = ReturnType<typeof useConnect>;
