import { useEffect, useRef, useState } from 'react';
import type { Device } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Field, Input, Spinner, CopyField } from '@/ui';
import { useDevices } from './api';
import { ApprovePairingDialog } from './ApprovePairing';
import { pairCodeMessages } from './pair-code.messages';
import { formatUserCode } from './pairing';

const { t } = pairCodeMessages;

export function useNewOwnDevice(devices: readonly Device[] | undefined, userId: string, approvedId: string | null): Device | null {
  const known = useRef<Set<string> | null>(null);
  if (known.current === null && devices) known.current = new Set(devices.map((d) => d.id));
  const list = devices ?? [];
  if (approvedId) return list.find((d) => d.id === approvedId) ?? null;
  const seen = known.current;
  if (!seen) return null;
  return list.find((d) => d.ownerId === userId && !d.revokedAt && !seen.has(d.id)) ?? null;
}

export function PairByCodeSteps({ command, onOnline }: { command: string; onOnline: (device: Device) => void }) {
  const { user } = useSession();
  const devices = useDevices();
  const [approvedId, setApprovedId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState<string | null>(null);
  const device = useNewOwnDevice(devices.data, user.id, approvedId);

  const refetch = devices.refetch;
  const online = device?.online === true;
  useEffect(() => {
    if (online) return;
    const id = window.setInterval(() => void refetch(), 5_000);
    return () => window.clearInterval(id);
  }, [online, refetch]);
  const reported = useRef(false);
  useEffect(() => {
    if (device?.online && !reported.current) {
      reported.current = true;
      onOnline(device);
    }
  }, [device, onOnline]);

  const valid = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code);
  return (
    <div className="space-y-3 text-sm" data-testid="pair-by-code">
      <ol className="list-decimal space-y-3 pl-5">
        <li className="space-y-1.5">
          <p>{t('step.run')}</p>
          <CopyField text={command} testId="pair-command" />
          <p className="text-xs text-muted">{t('step.runNote')}</p>
        </li>
        <li className="space-y-1.5">
          <p>{t('step.approve')}</p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) setChecking(code);
            }}
          >
            <Field label={t('code.label')} className="min-w-40 flex-1">
              {(p) => (
                <Input
                  {...p}
                  value={code}
                  onChange={(e) => setCode(formatUserCode(e.target.value))}
                  placeholder="KQ7M-4XPD"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono tracking-widest"
                />
              )}
            </Field>
            <Button type="submit" variant="outline" disabled={!valid}>
              {t('code.check')}
            </Button>
          </form>
        </li>
      </ol>
      <p className="flex items-center gap-2 text-muted" role="status">
        <Spinner className="size-4" />
        {device ? t('wait.online', { name: device.name }) : t('wait.code')}
      </p>
      {checking && (
        <ApprovePairingDialog
          code={checking}
          requireRetype={false}
          ownMachine
          onClose={() => setChecking(null)}
          onApproved={(d) => {
            setApprovedId(d.id);
            void refetch();
          }}
        />
      )}
    </div>
  );
}
