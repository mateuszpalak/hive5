import { useState } from 'react';
import { Laptop, Send, Server, ShieldCheck } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { api } from '@/shell';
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

export function RunWhereBadge({ run }: { run: AgentRunDetails }) {
  const devices = useRunnerDevices();
  const where = describeRunLocation(run, devices.data ?? []);
  const Icon = where.kind === 'server' ? (run.runtime === 'core' ? ShieldCheck : Server) : Laptop;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted" title={where.detail}>
      <Icon className="size-3.5" />
      <span className="truncate">{where.label}</span>
      {where.online !== null && <Badge tone={where.online ? 'success' : 'neutral'}>{where.online ? 'online' : 'offline'}</Badge>}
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
