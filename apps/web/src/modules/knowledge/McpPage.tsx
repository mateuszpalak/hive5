import { useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import type { ApiTokenInfo } from '@hive/contracts';
import { formatDate, useSession } from '@/shell';
import { Button, ConfirmDialog, Input, ListEmpty, Spinner, Tabs, toast, CopyField } from '@/ui';
import { useApiTokens, useMcpInfo, useTokenMutations } from './api';
import { KnowledgeTabPage, TabBox } from './TabPage';
import { formatDateTime } from './labels';
import { knowledgeMessages } from './messages';
import { errorMessage } from '@hive/contracts';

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

  const createToken = () => {
    if (!name.trim()) return;
    create.mutate(name.trim(), {
      onSuccess: ({ token: t }) => {
        setFresh(t);
        toast.success(tr('tokenCreated'), { description: tr('copyTheConfigurationBelowThe') });
      },
      onError: (err) => toast.error(tr('couldNotCreateTheToken'), { description: errorMessage(err) }),
    });
  };

  return (
    <KnowledgeTabPage section="mcp" title={tr('mcpServer')} description={tr('connectExternalAgentsEG')}>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <TabBox title={tr('1CreateAPersonalToken')}>
            <form
              className="flex flex-col gap-2.5 px-4 py-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                createToken();
              }}
            >
              <p className="text-small text-muted">{tr('theTokenActsOnYour')}</p>
              <div className="flex flex-wrap gap-2">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('tokenName')} maxLength={80} aria-label={tr('tokenName')} className="min-w-0 flex-1 basis-40" />
                <Button type="submit" variant="primary" icon={<KeyRound className="size-4" />} loading={create.isPending} disabled={!name.trim()}>
                  {tr('createToken')}
                </Button>
              </div>
              {fresh && (
                <>
                  <p className="text-small text-muted">{tr('newTokenVisibleOnlyNow')}</p>
                  <CopyField text={fresh} label={tr('token')} />
                </>
              )}
            </form>
          </TabBox>

          <TabBox title={tr('2AddTheServerTo')}>
            <div className="flex flex-col gap-2.5 px-4 py-3.5">
              <p className="text-small text-muted">{fresh ? tr('theConfigurationContainsYourNew') : tr('putYourTokenInPlace', { placeholder: tokenPlaceholder() })}</p>
              <Tabs
                variant="segmented"
                items={[
                  { id: 'cli', label: tr('terminalClaudeMcpAdd') },
                  { id: 'json', label: '.mcp.json' },
                ]}
                value={format}
                onChange={setFormat}
              />
              {format === 'cli' ? (
                <CopyField text={claudeCodeCommand(url, token, orgId)} label={tr('claudeCodeCommand')} />
              ) : (
                <>
                  <CopyField text={mcpJson(url, token, orgId)} label={tr('mcpJsonFile')} />
                  <p className="text-small text-muted">{tr('aFileInTheProject')}</p>
                </>
              )}
              <p className="text-small text-muted">
                {rich('serverAddress', { url: <code className="font-mono text-ink">{url}</code>, header: <code className="font-mono text-ink">Authorization: Bearer</code> })}
              </p>
            </div>
          </TabBox>

          <TabBox title={tr('yourTokens')} description={tr('revokeATokenWhenIt')}>
            {tokens.isLoading ? (
              <Spinner className="mx-auto my-6 size-5" />
            ) : (tokens.data?.length ?? 0) === 0 ? (
              <ListEmpty className="rounded-none bg-transparent">{tr('noTokens')}</ListEmpty>
            ) : (
              <ul role="list" aria-label={tr('yourTokens')} className="divide-y divide-line">
                {tokens.data!.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
                    <span className="min-w-0 flex-1 leading-snug">
                      <span className="block truncate text-ink">{t.name}</span>
                      <span className="block text-small text-muted">
                        {tr('createdAt', { date: formatDateTime(t.createdAt) })} · {t.lastUsedAt ? tr('lastUsedAt', { date: formatDateTime(t.lastUsedAt) }) : tr('unused')}
                      </span>
                    </span>
                    <span className="hidden shrink-0 text-small text-subtle sm:inline">{tr('expiresAt', { date: formatDate(t.expiresAt) })}</span>
                    <Button variant="ghost" size="icon-sm" aria-label={tr('revoke', { name: t.name })} title={tr('revoke', { name: t.name })} onClick={() => setRevoking(t)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </TabBox>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <TabBox title={tr('availableTools')}>
            {info.isLoading ? (
              <Spinner className="mx-auto my-6 size-5" />
            ) : (
              <ul role="list" aria-label={tr('availableTools')} className="divide-y divide-line">
                {info.data?.tools.map((t) => (
                  <li key={t.name} className="flex flex-col gap-0.5 px-4 py-2 sm:flex-row sm:items-baseline sm:gap-3">
                    <code className="shrink-0 font-mono text-xs leading-[19px] text-ink sm:w-36">{t.name}</code>
                    <span className="min-w-0 truncate text-small text-muted" title={t.description}>
                      {t.description}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </TabBox>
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
            onError: (err) => toast.error(tr('couldNotRevoke'), { description: errorMessage(err) }),
          })
        }
      />
    </KnowledgeTabPage>
  );
}
