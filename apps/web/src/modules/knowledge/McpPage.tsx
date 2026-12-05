import { useState } from 'react';
import { Check, Copy, KeyRound, Plug, Trash2 } from 'lucide-react';
import type { ApiTokenInfo } from '@hive/contracts';
import { formatDate, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Input, ListEmpty, ListGroup, ListRow, SettingsWell, Spinner, Tabs, toast } from '@/ui';
import { useApiTokens, useMcpInfo, useTokenMutations } from './api';
import { KNOWLEDGE_CONTENT, KnowledgeHeader, ListSection } from './components';
import { formatDateTime } from './labels';
import { knowledgeMessages } from './messages';

const { t: tr, rich } = knowledgeMessages;

const tokenPlaceholder = () => tr('tokenPlaceholder');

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
      <pre className="overflow-x-auto rounded-lg border border-border-faint bg-surface p-3 pr-12 font-mono text-xs leading-relaxed scrollbar-thin" aria-label={label}>
        {text}
      </pre>
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute top-2 right-2"
        aria-label={tr('copy', { label })}
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            toast.success(tr('copied'));
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </Button>
    </div>
  );
}

/** /knowledge/mcp: personal tokens + copy-paste config for Claude Code and other MCP clients. */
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
  const token = fresh ?? tokenPlaceholder();
  const orgId = orgs.length > 1 ? org.id : null;

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader section="mcp" title={tr('mcpServer')} description={tr('connectExternalAgentsEG')} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={KNOWLEDGE_CONTENT}>
          <div className="max-w-3xl space-y-8">
            {/* step 1: a form well (D69); the new token shows once inside the well, no tinted band */}
            <ListSection title={tr('1CreateAPersonalToken')} description={tr('theTokenActsOnYour')}>
              <SettingsWell
                as="form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!name.trim()) return;
                  create.mutate(name.trim(), {
                    onSuccess: ({ token: t }) => {
                      setFresh(t);
                      toast.success(tr('tokenCreated'), { description: tr('copyTheConfigurationBelowThe') });
                    },
                    onError: (err) => toast.error(tr('couldNotCreateTheToken'), { description: (err as Error).message }),
                  });
                }}
                actions={
                  <Button type="submit" variant="primary" icon={<KeyRound className="size-4" />} loading={create.isPending} disabled={!name.trim()}>
                    {tr('createToken')}
                  </Button>
                }
              >
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('tokenName')} maxLength={80} aria-label={tr('tokenName')} />
                {fresh && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">{tr('newTokenVisibleOnlyNow')}</p>
                    <CopyBlock text={fresh} label={tr('token')} />
                  </div>
                )}
              </SettingsWell>
            </ListSection>

            <ListSection title={tr('2AddTheServerTo')} description={fresh ? tr('theConfigurationContainsYourNew') : tr('putYourTokenInPlace', { placeholder: tokenPlaceholder() })}>
              <SettingsWell>
                <Tabs
                  variant="pill"
                  items={[
                    { id: 'cli', label: tr('terminalClaudeMcpAdd') },
                    { id: 'json', label: '.mcp.json' },
                  ]}
                  value={format}
                  onChange={setFormat}
                />
                {format === 'cli' ? (
                  <CopyBlock text={claudeCodeCommand(url, token, orgId)} label={tr('claudeCodeCommand')} />
                ) : (
                  <>
                    <CopyBlock text={mcpJson(url, token, orgId)} label={tr('mcpJsonFile')} />
                    <p className="text-xs text-muted">{tr('aFileInTheProject')}</p>
                  </>
                )}
                <p className="text-xs text-muted">
                  {rich('serverAddress', { url: <code className="rounded bg-fill px-1">{url}</code>, header: <code className="rounded bg-fill px-1">Authorization: Bearer</code> })}
                </p>
              </SettingsWell>
            </ListSection>

            <ListSection title={tr('availableTools')}>
              {info.isLoading ? (
                <Spinner className="mx-auto my-6 size-5" />
              ) : (
                <ListGroup aria-label={tr('availableTools')}>
                  {info.data?.tools.map((t) => (
                    <li key={t.name} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:gap-3">
                      <code className="shrink-0 font-mono text-sm font-medium sm:w-40">{t.name}</code>
                      <span className="text-sm text-muted">{t.description}</span>
                    </li>
                  ))}
                </ListGroup>
              )}
            </ListSection>

            <ListSection title={tr('yourTokens')} description={tr('revokeATokenWhenIt')}>
              {tokens.isLoading ? (
                <Spinner className="mx-auto my-6 size-5" />
              ) : (tokens.data?.length ?? 0) === 0 ? (
                <ListEmpty>{tr('noTokens')}</ListEmpty>
              ) : (
                <ListGroup aria-label={tr('yourTokens')}>
                  {tokens.data!.map((t) => (
                    <ListRow
                      key={t.id}
                      leading={<Plug className="text-muted" />}
                      title={t.name}
                      description={
                        <>
                          {tr('createdAt', { date: formatDateTime(t.createdAt) })} · {t.lastUsedAt ? tr('lastUsedAt', { date: formatDateTime(t.lastUsedAt) }) : tr('unused')}
                        </>
                      }
                      meta={
                        <Badge tone="neutral" className="hidden sm:inline-flex">
                          {tr('expiresAt', { date: formatDate(t.expiresAt) })}
                        </Badge>
                      }
                      actions={
                        <Button variant="ghost" size="icon-sm" aria-label={tr('revoke', { name: t.name })} title={tr('revoke', { name: t.name })} onClick={() => setRevoking(t)}>
                          <Trash2 className="size-4" />
                        </Button>
                      }
                    />
                  ))}
                </ListGroup>
              )}
            </ListSection>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        danger
        title={tr('revokeTheToken')}
        description={tr('agentsUsingTheTokenWill', { name: revoking?.name ?? '' })}
        confirmLabel={tr('revoke2')}
        loading={revoke.isPending}
        onConfirm={() =>
          revoking &&
          revoke.mutate(revoking.id, {
            onSuccess: () => {
              setRevoking(null);
              toast.success(tr('tokenRevoked'));
            },
            onError: (err) => toast.error(tr('couldNotRevoke'), { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}
