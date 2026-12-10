import { useState } from 'react';
import { Laptop, Send, Server, ShieldAlert, ShieldCheck } from 'lucide-react';
import { payerBlockReason, type AgentRunSandbox, type Device } from '@hive/contracts';
import { api } from '@/shell';
import { NoSandboxBadge, SandboxBadge, useServerSandbox } from './ServerSandbox';
import { Badge, Button, Input, toast } from '@/ui';
import { useRunnerDevices } from './api';
import type { AgentRunDetails } from './types';
import { runMessages } from './run.messages';

const { t: tr } = runMessages;

export interface RunLocation {
  kind: 'server' | 'device';
  label: string;
  detail: string;
  online: boolean | null;
}

export function describeRunLocation(run: Pick<AgentRunDetails, 'runner' | 'context' | 'runtime'> & { error?: string | null }, devices: Device[]): RunLocation {
  if (!run.runner.startsWith('device:') && payerBlockReason(run.error) === 'no_runner') return { kind: 'device', label: tr('where.noDevice'), detail: '', online: null };
  if (!run.runner.startsWith('device:')) {
    return run.runtime === 'core'
      ? { kind: 'server', label: tr('where.server'), detail: tr('where.core'), online: null }
      : { kind: 'server', label: tr('where.server'), detail: tr('where.sdk'), online: null };
  }
  const id = run.runner.slice('device:'.length);
  const device = devices.find((d) => d.id === id);
  const mine = run.context['requestedRunner'] === 'my-device';
  return {
    kind: 'device',
    label: tr(mine ? 'where.myDevice' : 'where.device', { name: device?.name ?? tr('where.unknown') }),
    detail: device ? tr('where.detail', { os: device.os || tr('where.deviceFallback'), owner: device.ownerName ? ` · ${device.ownerName}` : '' }) : tr('where.gone'),
    online: device ? device.online : false,
  };
}

export function serverRunSandbox(run: Pick<AgentRunDetails, 'runner' | 'runtime' | 'sandbox'>, serverSandbox: AgentRunSandbox | undefined): AgentRunSandbox | undefined {
  if (run.runner.startsWith('device:') || run.runtime === 'device') return undefined;
  if (run.sandbox) return run.sandbox;
  if (run.runtime === 'sdk') return 'none';
  return serverSandbox;
}

export function deviceRunSandbox(run: Pick<AgentRunDetails, 'runner' | 'runtime' | 'sandbox'>): AgentRunSandbox | undefined {
  if (!run.runner.startsWith('device:') && run.runtime !== 'device') return undefined;
  return run.sandbox ?? undefined;
}

export function sandboxNotices(texts: readonly string[]): string[] {
  return texts.filter((text) => /^(Sandbox( off| unavailable)?:|No sandbox on Windows)/.test(text)).slice(0, 5);
}

const SANDBOX_LABEL = { bwrap: 'bubblewrap', seatbelt: 'Seatbelt' } as const;

export function RunSandboxNote({ run, notices }: { run: Pick<AgentRunDetails, 'runner' | 'runtime' | 'sandbox'>; notices: readonly string[] }) {
  const sandbox = deviceRunSandbox(run);
  if (!sandbox) return null;
  const Icon = sandbox === 'none' ? ShieldAlert : ShieldCheck;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted" data-testid="run-sandbox-note">
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p>{sandbox === 'none' ? tr('sandbox.deviceNone') : tr('sandbox.device', { kind: SANDBOX_LABEL[sandbox] })}</p>
        {notices.length > 0 && (
          <>
            <p className="font-medium text-fg">{tr('sandbox.notices')}</p>
            <ul className="list-disc space-y-0.5 pl-4 break-words">
              {notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

export function RunWhereBadge({ run }: { run: AgentRunDetails }) {
  const devices = useRunnerDevices();
  const serverSandbox = useServerSandbox();
  const where = describeRunLocation(run, devices.data ?? []);
  const noSandbox = where.kind === 'server' && serverRunSandbox(run, serverSandbox) === 'none';
  const onDevice = where.kind === 'device' ? deviceRunSandbox(run) : undefined;
  const Icon = where.kind === 'server' ? (run.runtime === 'core' && !noSandbox ? ShieldCheck : Server) : Laptop;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5 text-xs text-muted" title={where.detail}>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{where.label}</span>
      </span>
      {where.online !== null && <Badge tone={where.online ? 'success' : 'neutral'}>{where.online ? 'online' : 'offline'}</Badge>}
      {noSandbox && <NoSandboxBadge />}
      {onDevice === 'none' && <NoSandboxBadge device />}
      {(onDevice === 'bwrap' || onDevice === 'seatbelt') && <SandboxBadge kind={onDevice} />}
    </span>
  );
}

export function SteerBox({ runId }: { runId: string }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      await api.post(`/api/agents/runs/${runId}/steer`, { text: t });
      setText('');
      toast.success(tr('steer.sent'));
    } catch (err) {
      toast.error(tr('steer.failed'), { description: (err as Error).message });
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="flex items-center gap-2 border-t border-border bg-surface px-3 py-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={tr('steer.placeholder')} aria-label={tr('steer.label')} className="flex-1" maxLength={20_000} />
      <Button type="submit" size="sm" variant="primary" icon={<Send className="size-3.5" />} loading={sending} disabled={!text.trim()}>
        {tr('send')}
      </Button>
    </form>
  );
}
