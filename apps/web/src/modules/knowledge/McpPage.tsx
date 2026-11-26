import { useState } from 'react';
import { Check, Copy, KeyRound, Plug, Trash2 } from 'lucide-react';
import type { ApiTokenInfo } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Input, Spinner, Tabs, toast } from '@/ui';
import { useApiTokens, useMcpInfo, useTokenMutations } from './api';
import { KnowledgeHeader } from './components';
import { formatDateTime } from './labels';

const TOKEN_PLACEHOLDER = '<TWÓJ_TOKEN>';

export function claudeCodeCommand(url: string, token: string, orgId: string | null): string {
  const org = orgId ? ` \\\n  --header "x-hive-org: ${orgId}"` : '';
  return `claude mcp add --transport http --scope user hive ${url} \\\n  --header "Authorization: Bearer ${token}"${org}`;
}

export function mcpJson(url: string, token: string, orgId: string | null): string {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (orgId) headers['x-hive-org'] = orgId;
  return JSON.stringify({ mcpServers: { hive: { type: 'http', url, headers } } }, null, 2);
}

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 pr-12 font-mono text-xs leading-relaxed scrollbar-thin" aria-label={label}>
        {text}
      </pre>
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute top-2 right-2"
        aria-label={`Kopiuj: ${label}`}
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            toast.success('Skopiowano');
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </Button>
    </div>
  );
}

/** /knowledge/mcp — personal tokens + copy-paste config for Claude Code and other MCP clients. */
export function McpPage() {
  const { org, orgs } = useSession();
  const info = useMcpInfo();
  const tokens = useApiTokens();
  const { create, revoke } = useTokenMutations();
  const [name, setName] = useState('Claude Code – laptop');
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenInfo | null>(null);
  const [format, setFormat] = useState<'cli' | 'json'>('cli');

  const url = info.data?.url ?? `${window.location.origin}/mcp`;
  const token = fresh ?? TOKEN_PLACEHOLDER;
  const orgId = orgs.length > 1 ? org.id : null;

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader section="mcp" title="Serwer MCP" description="Podłącz zewnętrznych agentów (np. Claude Code) do wspólnej wiedzy organizacji." />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          <Card>
            <CardHeader title="1. Utwórz osobisty token" description="Token działa w Twoim imieniu: agent widzi to, co Ty (w tym Twoje prywatne dokumenty i pamięć)." />
            <form
              className="flex flex-col gap-2 p-4 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                create.mutate(name.trim(), {
                  onSuccess: ({ token: t }) => {
                    setFresh(t);
                    toast.success('Token utworzony', { description: 'Skopiuj konfigurację poniżej — token nie będzie już widoczny.' });
                  },
                  onError: (err) => toast.error('Nie udało się utworzyć tokenu', { description: (err as Error).message }),
                });
              }}
            >
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nazwa tokenu" maxLength={80} aria-label="Nazwa tokenu" className="flex-1" />
              <Button type="submit" variant="primary" icon={<KeyRound className="size-4" />} loading={create.isPending} disabled={!name.trim()}>
                Utwórz token
              </Button>
            </form>
            {fresh && (
              <div className="space-y-2 border-t border-border bg-accent-soft/50 p-4">
                <p className="text-sm font-medium">Nowy token (widoczny tylko teraz):</p>
                <CopyBlock text={fresh} label="Token" />
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="2. Dodaj serwer do Claude Code" description={fresh ? 'Konfiguracja zawiera Twój nowy token.' : `Wstaw swój token w miejsce ${TOKEN_PLACEHOLDER}.`} />
            <div className="space-y-3 p-4">
              <Tabs
                variant="pill"
                items={[
                  { id: 'cli', label: 'Terminal (claude mcp add)' },
                  { id: 'json', label: '.mcp.json' },
                ]}
                value={format}
                onChange={setFormat}
              />
              {format === 'cli' ? (
                <CopyBlock text={claudeCodeCommand(url, token, orgId)} label="Polecenie Claude Code" />
              ) : (
                <>
                  <CopyBlock text={mcpJson(url, token, orgId)} label="Plik .mcp.json" />
                  <p className="text-xs text-muted">Plik w katalogu projektu (zakres projektu) albo wpis w ~/.claude.json. Nie commituj tokenu do repozytorium.</p>
                </>
              )}
              <p className="text-xs text-muted">
                Adres serwera: <code className="rounded bg-surface-2 px-1">{url}</code> (streamable HTTP, nagłówek <code className="rounded bg-surface-2 px-1">Authorization: Bearer</code>).
              </p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Dostępne narzędzia" />
            {info.isLoading ? (
              <Spinner className="mx-auto my-6 size-5" />
            ) : (
              <ul className="divide-y divide-border">
                {info.data?.tools.map((t) => (
                  <li key={t.name} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:gap-3">
                    <code className="shrink-0 font-mono text-sm font-medium sm:w-40">{t.name}</code>
                    <span className="text-sm text-muted">{t.description}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Twoje tokeny" description="Unieważnij token, gdy nie jest już potrzebny lub urządzenie zginęło." />
            {tokens.isLoading ? (
              <Spinner className="mx-auto my-6 size-5" />
            ) : (tokens.data?.length ?? 0) === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted">Brak tokenów.</p>
            ) : (
              <ul className="divide-y divide-border">
                {tokens.data!.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
                    <Plug className="size-4 shrink-0 text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{t.name}</p>
                      <p className="text-xs text-muted">
                        utworzono {formatDateTime(t.createdAt)} · {t.lastUsedAt ? `ostatnio ${formatDateTime(t.lastUsedAt)}` : 'nieużywany'}
                      </p>
                    </div>
                    <Badge tone="neutral" className="hidden sm:inline-flex">
                      do {new Date(t.expiresAt).toLocaleDateString('pl-PL')}
                    </Badge>
                    <Button variant="ghost" size="icon-sm" aria-label={`Unieważnij ${t.name}`} onClick={() => setRevoking(t)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        danger
        title="Unieważnić token?"
        description={`Agenci używający tokenu „${revoking?.name}” stracą dostęp do Hive5.`}
        confirmLabel="Unieważnij"
        loading={revoke.isPending}
        onConfirm={() =>
          revoking &&
          revoke.mutate(revoking.id, {
            onSuccess: () => {
              setRevoking(null);
              toast.success('Token unieważniony');
            },
            onError: (err) => toast.error('Nie udało się unieważnić', { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}
