import { useState } from 'react';
import { Laptop, Send, Server, ShieldCheck } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { api, NoSandboxBadge, useServerSandbox } from '@/shell';
import { Badge, Button, Input, toast } from '@/ui';
import { useRunnerDevices } from './api';
import type { AgentRunDetails } from './types';
import { runMessages } from './run.messages';

const { t: tr } = runMessages;

/** Where a run executes (PLAN §4a/§4b), as shown on the run page. */
export interface RunLocation {
  kind: 'server' | 'device';
  label: string;
  detail: string;
  online: boolean | null;
}

export function describeRunLocation(run: Pick<AgentRunDetails, 'runner' | 'context' | 'runtime'>, devices: Device[]): RunLocation {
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

/**
 * PLQ-556 (D53): did this server run get an OS sandbox? What the run recorded wins; the in-process
 * Agent SDK never has one; otherwise (not started yet, runs before PLQ-556) the server's current
 * state. `undefined` = a device run or not known yet (no chip).
 */
export function serverRunSandbox(run: Pick<AgentRunDetails, 'runner' | 'runtime' | 'sandbox'>, serverSandbox: 'none' | 'bwrap' | undefined): 'none' | 'bwrap' | undefined {
  if (run.runner.startsWith('device:') || run.runtime === 'device') return undefined;
  if (run.sandbox) return run.sandbox;
  if (run.runtime === 'sdk') return 'none';
  return serverSandbox;
}

export function RunWhereBadge({ run }: { run: AgentRunDetails }) {
  const devices = useRunnerDevices();
  const serverSandbox = useServerSandbox();
  const where = describeRunLocation(run, devices.data ?? []);
  const noSandbox = where.kind === 'server' && serverRunSandbox(run, serverSandbox) === 'none';
  // the shield means isolation: not for a server run without a sandbox
  const Icon = where.kind === 'server' ? (run.runtime === 'core' && !noSandbox ? ShieldCheck : Server) : Laptop;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5 text-xs text-muted" title={where.detail}>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{where.label}</span>
      </span>
      {where.online !== null && <Badge tone={where.online ? 'success' : 'neutral'}>{where.online ? 'online' : 'offline'}</Badge>}
      {noSandbox && <NoSandboxBadge />}
    </span>
  );
}

/** Extra instruction for a run in progress (hive5-core and device runs are steerable). */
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
