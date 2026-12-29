import { useId, useState } from 'react';
import { Hash, Plus, X } from 'lucide-react';
import { DEFAULT_AGENT_CHAIN_LIMITS, LIMIT_PAUSE_PERCENT, type Id } from '@hive/contracts';
import { Button, Dialog, Field, ListEmpty, ListGroup, ListRow, ListSection, Select, SettingsWell, Spinner } from '@/ui';
import { OrgAutonomyCard } from './autonomy';
import { fromForm, LimitsFields, toForm, type LimitsForm } from './chain-limits-fields';
import { guardMessages } from './guard.messages';
import { useChainSettings, useSaveChainSettings } from './limit-guard';
import { SafetyWizardEntry } from './safety/SafetyWizardEntry';
import { useChainChannels } from './use-limit-cards';

const { t } = guardMessages;

export function AgentAutonomyPanel() {
  return (
    <div className="space-y-5">
      <SafetyWizardEntry />
      <OrgAutonomyCard />
      <ChainBrakePanel />
    </div>
  );
}

export function ChainBrakePanel() {
  const settingsQ = useChainSettings();
  const channelsQ = useChainChannels();
  const [form, setForm] = useState<LimitsForm | null>(null);
  const [adding, setAdding] = useState(false);
  const [newChannel, setNewChannel] = useState<Id | ''>('');
  const [newLimits, setNewLimits] = useState(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
  const addFormId = useId();
  const save = useSaveChainSettings();

  if (settingsQ.isLoading) return <Spinner />;
  const settings = settingsQ.data;
  if (!settings) return <p className="text-sm text-danger">{t('settings.loadFailed')}</p>;
  const current = form ?? toForm(settings.org);
  const parsed = fromForm(current);
  const overridden = new Set(settings.channels.map((c) => c.channelId));
  const free = (channelsQ.data ?? []).filter((c) => !overridden.has(c.id));
  const parsedNew = fromForm(newLimits);
  const addingException = save.isPending && Boolean(save.variables?.channels?.[0]?.limits);
  const closeAdd = () => {
    setAdding(false);
    setNewChannel('');
    setNewLimits(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
  };
  const addButton = (
    <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
      {t('settings.addException')}
    </Button>
  );

  return (
    <div className="space-y-5">
      <ListSection title={t('settings.brake')} description={t('settings.brakeHelp')}>
        <SettingsWell
          actionsStart={settings.orgIsDefault ? t('settings.defaults', { runs: DEFAULT_AGENT_CHAIN_LIMITS.maxRuns, percent: DEFAULT_AGENT_CHAIN_LIMITS.maxFiveHourPercent }) : t('settings.sameChain')}
          actions={
            <Button
              variant="primary"
              disabled={!parsed || save.isPending}
              loading={save.isPending && !save.variables?.channels}
              onClick={() => parsed && save.mutate({ org: parsed }, { onSuccess: () => setForm(null) })}
            >
              {t('save')}
            </Button>
          }
        >
          <LimitsFields value={current} onChange={setForm} />
        </SettingsWell>
      </ListSection>

      <ListSection title={t('settings.exceptions')} description={t('settings.exceptionsHelp')} actions={addButton}>
        {settings.channels.length === 0 ? (
          <ListEmpty icon={<Hash />}>{t('settings.noExceptions')}</ListEmpty>
        ) : (
          <ListGroup aria-label={t('settings.exceptions')}>
            {settings.channels.map((c) => (
              <ListRow
                key={c.channelId}
                leading={<Hash className="text-muted" aria-hidden />}
                title={c.channelName}
                description={<span className="tabular-nums">{t('settings.exceptionLimits', { runs: c.limits.maxRuns, percent: c.limits.maxFiveHourPercent })}</span>}
                actions={
                  <Button variant="ghost" icon={<X className="size-4" />} disabled={save.isPending} onClick={() => save.mutate({ channels: [{ channelId: c.channelId, limits: null }] })}>
                    {t('delete')}
                  </Button>
                }
              />
            ))}
          </ListGroup>
        )}
      </ListSection>

      <p className="max-w-prose text-sm text-muted">{t('settings.pauseNote', { percent: LIMIT_PAUSE_PERCENT })}</p>

      <Dialog
        open={adding}
        onClose={closeAdd}
        persistent={addingException}
        title={t('settings.addException')}
        description={t('settings.exceptionsHelp')}
        footer={
          <>
            <Button variant="ghost" onClick={closeAdd} disabled={addingException}>
              {t('cancel')}
            </Button>
            <Button type="submit" form={addFormId} variant="primary" disabled={!newChannel || !parsedNew || (save.isPending && !addingException)} loading={addingException}>
              {t('settings.addException')}
            </Button>
          </>
        }
      >
        <form
          id={addFormId}
          className="space-y-4"
          aria-label={t('settings.addException')}
          onSubmit={(e) => {
            e.preventDefault();
            if (newChannel && parsedNew) save.mutate({ channels: [{ channelId: newChannel, limits: parsedNew }] }, { onSuccess: closeAdd });
          }}
        >
          <Field label={t('settings.channel')}>
            {(p) => (
              <Select {...p} value={newChannel} onChange={(e) => setNewChannel(e.target.value)} data-autofocus>
                <option value="">{t('settings.pickChannel')}</option>
                {free.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <LimitsFields value={newLimits} onChange={setNewLimits} />
        </form>
      </Dialog>
    </div>
  );
}
