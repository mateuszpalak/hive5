import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Field, Input, Spinner, toast } from '@/ui';
import { useDevices } from './api';
import { ApprovePairingDialog } from './ApprovePairing';
import { pairCodeMessages } from './pair-code.messages';
import { formatUserCode } from './pairing';

const { t } = pairCodeMessages;

/**
 * The device that showed up since `devices` was first loaded and belongs to `userId`: a machine
 * paired while the steps below were on screen (approved here, in another tab or on another
 * computer). `approvedId` wins: the device the approval in this view returned.
 */
export function useNewOwnDevice(devices: readonly Device[] | undefined, userId: string, approvedId: string | null): Device | null {
  const known = useRef<Set<string> | null>(null);
  if (known.current === null && devices) known.current = new Set(devices.map((d) => d.id));
  const list = devices ?? [];
  if (approvedId) return list.find((d) => d.id === approvedId) ?? null;
  const seen = known.current;
  if (!seen) return null;
  return list.find((d) => d.ownerId === userId && !d.revokedAt && !seen.has(d.id)) ?? null;
}

/**
 * PLQ-586 (D64 c1): pair a machine with a command that carries **no secret**. runner.sh (or
 * `hive5-core pair`) asks the server for a device code and prints an "Approve in Hive5" link and the
 * code; the signed-in person approves it (`ApprovePairingDialog`: name, system, address, retyped
 * code) and the device is theirs. Used by "Add server (VPS)" in the browser and by the host card.
 * `onOnline` fires once the new device is online.
 */
export function PairByCodeSteps({ command, onOnline }: { command: string; onOnline: (device: Device) => void }) {
  const { user } = useSession();
  const devices = useDevices();
  const [approvedId, setApprovedId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState<string | null>(null);
  const device = useNewOwnDevice(devices.data, user.id, approvedId);

  // the approval may happen in another tab: look again until the device is online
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
          <CopyCommand text={command} />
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
          // typed by the person from the machine's screen: no retyping
          requireRetype={false}
          // the person started this flow and ran the command on their own machine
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

function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-surface-2 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 py-1.5 font-mono text-xs break-all" data-testid="pair-command">
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error(t('copyFailed')),
          )
        }
      >
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}
