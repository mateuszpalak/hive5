import { useEffect, useId, useState, type MouseEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { Bug, Copy, ExternalLink, Keyboard, Mail, RotateCcw } from 'lucide-react';
import type { SupportContact } from '@hive/contracts';
import { openShortcutsHelp } from '@/lib/commands';
import { useWsStatus } from '@/lib/hooks';
import { useServerContract } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import type { WsStatus } from '@/lib/ws';
import { platform } from '@/platform';
import { Button, Card, CardHeader, NavTabs, PageHeader, Textarea, toast } from '@/ui';
import { ShortcutKeys } from '../CommandPalette';
import { buildReport } from './report';
import { supportMessages } from './messages';

/**
 * PLQ-466: "Support": how to get help: the server's support contact (HIVE_SUPPORT_URL /
 * HIVE_SUPPORT_EMAIL, hidden when unset), the keyboard shortcuts and "Report a problem", a report with
 * versions and platform only (no secrets, no message content) to copy into a bug report.
 */

export const REPORT_ID = 'zglos-problem';

const connectionLabel = (s: WsStatus): string => supportMessages.t(`conn.${s}`);

/** the most useful shortcuts; the full list is in the ⌘/ dialog */
const KEY_SHORTCUTS = [
  { keys: 'mod+k', label: 'palette' },
  { keys: 'mod+shift+k', label: 'newMessage' },
  { keys: 'mod+j', label: 'nextWaiting' },
  { keys: 'mod+\\', label: 'sidebar' },
  { keys: 'mod+/', label: 'all' },
] as const;

function openOutside(url: string) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    platform.openExternal(url).catch(() => toast.error(supportMessages.t('openLinkFailed'), { description: url }));
  };
}

/** mailto: the browser handles it in place; the desktop app hands it to the system (Rust allows `mailto:`) */
function openMail(href: string) {
  if (platform.isNative) platform.openExternal(href).catch(() => toast.error(supportMessages.t('openMailFailed')));
  else window.location.href = href;
}

/** `https://example.com/help/` → `example.com/help` */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function ContactCard({ support }: { support: SupportContact }) {
  return (
    <Card>
      <CardHeader title={supportMessages.t('contact.title')} description={supportMessages.t('contact.description')} />
      <dl className="divide-y divide-border">
        {support.url && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <dt className="w-32 shrink-0 text-sm text-muted">{supportMessages.t('contact.site')}</dt>
            <dd className="min-w-0 flex-1">
              <a
                href={support.url}
                onClick={openOutside(support.url)}
                className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-fg underline decoration-border underline-offset-4 hover:decoration-accent"
              >
                <span className="truncate">{shortUrl(support.url)}</span>
                <ExternalLink className="size-3.5 shrink-0 text-muted" aria-hidden />
              </a>
            </dd>
          </div>
        )}
        {support.email && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <dt className="w-32 shrink-0 text-sm text-muted">{supportMessages.t('contact.email')}</dt>
            <dd className="min-w-0 flex-1">
              <a
                href={`mailto:${support.email}`}
                onClick={(e) => {
                  e.preventDefault();
                  openMail(`mailto:${support.email}`);
                }}
                className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-fg underline decoration-border underline-offset-4 hover:decoration-accent"
              >
                <span className="truncate">{support.email}</span>
              </a>
            </dd>
          </div>
        )}
      </dl>
    </Card>
  );
}

function ShortcutsCard() {
  return (
    <Card>
      <CardHeader
        title={supportMessages.t('shortcuts.title')}
        description={supportMessages.t('shortcuts.description')}
        actions={
          <Button size="sm" variant="outline" icon={<Keyboard className="size-4" />} onClick={() => openShortcutsHelp()}>
            {supportMessages.t('shortcuts.all')}
          </Button>
        }
      />
      <ul className="divide-y divide-border">
        {KEY_SHORTCUTS.map((s) => (
          <li key={s.keys} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1">{supportMessages.t(`key.${s.label}`)}</span>
            <ShortcutKeys keys={s.keys} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ReportCard({ serverVersion, email }: { serverVersion: string | null; email: string | null }) {
  const contract = useServerContract();
  const connection = useWsStatus();
  const appVersion = useQuery({ queryKey: ['support', 'app-version'], queryFn: () => platform.appVersion(), enabled: platform.isNative, staleTime: Infinity });
  const fieldId = useId();
  const generated = buildReport({
    now: new Date(),
    kind: platform.kind,
    appVersion: appVersion.data ?? null,
    serverVersion,
    contract,
    userAgent: navigator.userAgent,
    language: navigator.language,
    connection: connectionLabel(connection),
  });
  // the person writes the description into the text; until they edit it, it follows fresh data
  const [text, setText] = useState<string | null>(null);
  const value = text ?? generated;
  // ⌘K "Report a problem" opens /support#zglos-problem: bring the report into view
  const hash = useRouterState({ select: (s) => s.location.hash });
  useEffect(() => {
    if (hash === REPORT_ID) focusReport();
  }, [hash]);

  const copy = () =>
    void navigator.clipboard.writeText(value).then(
      () => toast.success(supportMessages.t('report.copied')),
      () => toast.error(supportMessages.t('report.copyFailed'), { description: supportMessages.t('report.copyManually') }),
    );

  return (
    <Card id={REPORT_ID} className="scroll-mt-4">
      <CardHeader title={supportMessages.t('report.cardTitle')} description={supportMessages.t('report.cardDescription')} />
      <div className="space-y-3 p-4">
        <label htmlFor={fieldId} className="sr-only">
          {supportMessages.t('report.field')}
        </label>
        <Textarea id={fieldId} value={value} onChange={(e) => setText(e.target.value)} rows={17} spellCheck={false} className="font-mono text-xs leading-5" />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Copy className="size-4" />} onClick={copy}>
            {supportMessages.t('report.copy')}
          </Button>
          {email && (
            <Button
              variant="outline"
              icon={<Mail className="size-4" />}
              onClick={() => openMail(`mailto:${email}?subject=${encodeURIComponent(supportMessages.t('report.title'))}&body=${encodeURIComponent(value)}`)}
            >
              {supportMessages.t('report.email')}
            </Button>
          )}
          {text !== null && (
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setText(null)}>
              {supportMessages.t('report.reset')}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

type SupportTab = 'help' | 'report';

/**
 * /support: two tabs (D59): Help (the support contact and the key shortcuts) and Report a problem
 * (`?tab=report`; `#zglos-problem` also opens it and puts the cursor in the report).
 */
export function SupportPage() {
  const health = useQuery({ queryKey: SERVER_HEALTH_KEY, queryFn: fetchServerHealth, retry: false, staleTime: 30_000 });
  const support = health.data?.support ?? null;
  const tab: SupportTab = useRouterState({ select: (s) => ((s.location.search as Record<string, unknown>)['tab'] === 'report' || s.location.hash === REPORT_ID ? 'report' : 'help') });
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader width="narrow" title={supportMessages.t('page.title')} description={supportMessages.t('page.description')} />
      <NavTabs<SupportTab>
        width="narrow"
        label={supportMessages.t('page.title')}
        value={tab}
        items={[
          { id: 'help', label: supportMessages.t('nav.help'), icon: <Keyboard />, to: '/support' },
          { id: 'report', label: supportMessages.t('nav.report'), icon: <Bug />, to: '/support', search: { tab: 'report' } },
        ]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 p-4 sm:px-6">
          {tab === 'report' ? (
            <ReportCard serverVersion={health.data?.version ?? null} email={support?.email ?? null} />
          ) : (
            <>
              {support && <ContactCard support={support} />}
              <ShortcutsCard />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function focusReport() {
  const card = document.getElementById(REPORT_ID);
  card?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  card?.querySelector('textarea')?.focus({ preventScroll: true });
}
