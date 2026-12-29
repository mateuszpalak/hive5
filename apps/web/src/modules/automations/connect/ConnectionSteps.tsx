import { useState } from 'react';
import { ArrowUpRight, RotateCw } from 'lucide-react';
import { Badge, Button, Disclosure, ExternalAnchor, Field, Input, Spinner } from '@/ui';
import { connectMessages } from './connect.messages';
import { CONNECT_SERVICES, customUrl, testHint, tokenPage } from './services';
import type { Connect } from './use-connect';

export const EXTERNAL_LINK = 'inline-flex min-h-control-md items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline pointer-coarse:min-h-touch';

function Permissions({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  return (
    <section aria-label={t('token.permissions')} className="space-y-1.5">
      <h4 className="text-small font-medium text-ink">{t('token.permissions')}</h4>
      <ul className="divide-y divide-line rounded-lg border border-line text-sm">
        {CONNECT_SERVICES[connect.slug].permissions.map((p) => (
          <li key={p.name} className="flex flex-wrap items-baseline gap-x-2 px-3 py-1.5">
            <span className="font-medium text-ink">{p.name}</span>
            <span className="text-ink">{t(`level.${p.level}`)}</span>
            <span className="text-small text-muted sm:ml-auto">{t(`use.${p.use}`)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TokenStep({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, integration, draft, errors, edit } = connect;
  const { tokenKey, tokenExample, orgKey, defaultUrl } = CONNECT_SERVICES[slug];
  const [advanced, setAdvanced] = useState(false);
  const custom = customUrl(slug, draft.url);
  const open = advanced || errors.url !== undefined;
  return (
    <div className="space-y-4">
      {orgKey && (
        <Field label={t('token.org')} help={t('token.orgHelp')} error={errors.org && t(`error.${errors.org}`)}>
          {(p) => <Input {...p} value={draft.org} onChange={(e) => edit({ org: e.target.value })} placeholder="my-company" autoComplete="off" autoCapitalize="off" spellCheck={false} data-autofocus />}
        </Field>
      )}
      <div>
        <ExternalAnchor href={tokenPage(slug, draft)} className={EXTERNAL_LINK}>
          {t(`token.create.${slug}`)}
          <ArrowUpRight className="size-3.5" aria-hidden />
        </ExternalAnchor>
        <p className="text-sm text-pretty text-muted">{t(`token.how.${slug}`)}</p>
      </div>
      <Permissions connect={connect} />
      <Field label={t('token.label')} error={errors.token && t(`error.${errors.token}`)}>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="off"
            value={draft.token}
            onChange={(e) => edit({ token: e.target.value })}
            placeholder={integration.secrets[tokenKey] ? t('token.kept') : tokenExample}
            {...(orgKey ? {} : { 'data-autofocus': true })}
          />
        )}
      </Field>
      <Disclosure title={t('advanced')} summary={!open && custom ? `${t(`url.${slug}`)}: ${custom}` : undefined} open={open} onOpenChange={setAdvanced}>
        <Field label={t(`url.${slug}`)} help={t(`url.help.${slug}`)} error={errors.url && t(`error.${errors.url}`)}>
          {(p) => <Input {...p} type="url" value={draft.url} onChange={(e) => edit({ url: e.target.value })} placeholder={defaultUrl} autoComplete="off" />}
        </Field>
      </Disclosure>
    </div>
  );
}

export function TestStep({ connect, onBack, onAnyway }: { connect: Connect; onBack: () => void; onAnyway: () => void }) {
  const { t } = connectMessages.useT();
  const { slug, tested, testing, busy, isOn, changed, testConnection } = connect;
  const { name } = CONNECT_SERVICES[slug];
  return (
    <div className="space-y-4">
      <div role="status" className="flex min-h-20 flex-col justify-center gap-1.5 rounded-lg border border-line bg-panel px-4 py-3 text-sm">
        {testing ? (
          <p className="flex items-center gap-2 text-muted">
            <Spinner className="size-4" />
            <span className="loading-late">{t('test.running', { name })}</span>
          </p>
        ) : (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone={tested ? (tested.ok ? 'success' : 'danger') : 'neutral'}>{tested ? t(tested.ok ? 'test.passed' : 'test.failed') : t('test.none')}</Badge>
              {tested && <span className="min-w-0 [overflow-wrap:anywhere] text-ink">{tested.message}</span>}
            </p>
            {tested && !tested.ok && <p className="text-pretty text-muted">{t(`hint.${testHint(tested.message)}`, { name })}</p>}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={tested ? 'outline' : 'secondary'} icon={<RotateCw className="size-4" />} disabled={testing || busy} onClick={() => void testConnection()}>
          {t(tested ? 'test.again' : 'test.run')}
        </Button>
        {tested && !tested.ok && (
          <>
            <Button variant="outline" disabled={testing || busy} onClick={onBack}>
              {t('test.back')}
            </Button>
            <Button variant="ghost" disabled={testing || busy} onClick={onAnyway}>
              {t('test.anyway')}
            </Button>
          </>
        )}
      </div>
      <p className="text-sm text-pretty text-muted">{isOn ? t(changed ? 'test.saves' : 'test.nothing') : t('test.turnsOn', { name })}</p>
    </div>
  );
}
