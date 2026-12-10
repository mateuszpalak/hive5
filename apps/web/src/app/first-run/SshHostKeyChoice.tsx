import type { VpsProbe } from '@/platform';
import { Badge, Button } from '@/ui';
import { firstRunMessages } from './messages';

export function SshHostKeyChoice({ probe, onTrust }: { probe: VpsProbe; onTrust: (fingerprint: string) => void }) {
  const { t, rich } = firstRunMessages.useT();
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{t('ssh.keyTitle')}</p>
      <p className="text-muted">{rich('ssh.keyBody', { command: <code className="font-mono text-xs">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> })}</p>
      {probe.keyChanged && (
        <div className="space-y-1" role="alert">
          <Badge tone="danger">{t('ssh.keyChanged')}</Badge>
          <p className="text-xs text-muted">{t('ssh.keyChangedBody')}</p>
        </div>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {probe.keys.map((k) => (
          <li key={k.fingerprint} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-muted">{k.keyType}</span>
              <code className="block font-mono text-xs break-all">{k.fingerprint}</code>
            </span>
            <Button size="sm" variant="outline" onClick={() => onTrust(k.fingerprint)}>
              {t('ssh.trust')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
