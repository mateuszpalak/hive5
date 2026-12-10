import { useEffect, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { Bug, ChevronRight, Copy, ExternalLink, Globe, Keyboard, Mail, RotateCcw, Sparkles } from 'lucide-react';
import type { SupportContact } from '@hive/contracts';
import { openShortcutsHelp } from '@/lib/commands';
import { useWsStatus } from '@/lib/hooks';
import { useServerContract } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { prefersReducedMotion } from '@/lib/use-media-query';
import type { WsStatus } from '@/lib/ws';
import { platform } from '@/platform';
import { Button, ListGroup, ListRow, ListSection, NavTabs, PageHeader, SettingsWell, Textarea, toast } from '@/ui';
import { ShortcutKeys } from '../CommandPalette';
import { buildReport } from './report';
import { supportMessages } from './messages';
import { whatsNewMessages } from '../whats-new/messages';
import { RELEASES } from '../whats-new/releases';
import { releaseMessages } from '../whats-new/releases.messages';
import { releasesUpTo } from '../whats-new/show';
import { APP_VERSION } from '../whats-new/version';
import { releaseMeta } from '../whats-new/release-meta';

export const REPORT_ID = 'zglos-problem';

const connectionLabel = (s: WsStatus): string => supportMessages.t(`conn.${s}`);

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

function openMail(href: string) {
  if (platform.isNative) platform.openExternal(href).catch(() => toast.error(supportMessages.t('openMailFailed')));
  else window.location.href = href;
}

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

const STRETCH =
  'outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset';

function LinkRow({
  icon,
  term,
  href,
  onClick,
  children,
  external,
}: {
  icon: ReactNode;
  term: string;
  href: string;
  onClick: (e: MouseEvent<HTMLAnchorElement>) => void;
  children: string;
  external?: boolean;
}) {
  return (
    <li data-list-row className="relative flex min-h-12 items-center gap-3 px-4 py-2 transition-colors duration-(--motion-exit) hover:bg-hover motion-reduce:transition-none">
      <div className="grid size-8 shrink-0 place-items-center text-muted [&>svg]:size-4" aria-hidden>
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <a href={href} onClick={onClick} className={`flex min-w-0 items-center text-sm font-medium text-fg ${STRETCH}`}>
          <span className="truncate">{children}</span>
        </a>
        <div className="truncate text-xs text-muted">{term}</div>
      </div>
      {external && <ExternalLink className="size-3.5 shrink-0 text-muted" aria-hidden />}
    </li>
  );
}

function ContactSection({ support }: { support: SupportContact }) {
  return (
    <ListSection title={supportMessages.t('contact.title')} description={supportMessages.t('contact.description')}>
      <ListGroup aria-label={supportMessages.t('contact.title')}>
        {support.url && (
          <LinkRow icon={<Globe />} term={supportMessages.t('contact.site')} href={support.url} onClick={openOutside(support.url)} external>
            {shortUrl(support.url)}
          </LinkRow>
        )}
        {support.email && (
          <LinkRow
            icon={<Mail />}
            term={supportMessages.t('contact.email')}
            href={`mailto:${support.email}`}
            onClick={(e) => {
              e.preventDefault();
              openMail(`mailto:${support.email}`);
            }}
          >
            {support.email}
          </LinkRow>
        )}
      </ListGroup>
    </ListSection>
  );
}

function WhatsNewSection() {
  const latest = releasesUpTo(RELEASES, APP_VERSION)[0];
  return (
    <ListSection title={whatsNewMessages.t('support.title')} description={whatsNewMessages.t('support.description')}>
      <ListGroup aria-label={whatsNewMessages.t('support.title')}>
        <ListRow
          to="/whats-new"
          leading={
            <span className="card-quiet-icon" aria-hidden>
              <Sparkles />
            </span>
          }
          title={latest ? releaseMessages.tKey(latest.title) : whatsNewMessages.t('title')}
          description={latest ? releaseMeta(latest) : whatsNewMessages.t('version', { version: APP_VERSION })}
          meta={<ChevronRight className="size-4 text-subtle" aria-hidden />}
        />
      </ListGroup>
    </ListSection>
  );
}

function ShortcutsSection() {
  return (
    <ListSection
      title={supportMessages.t('shortcuts.title')}
      description={supportMessages.t('shortcuts.description')}
      actions={
        <Button size="sm" variant="outline" icon={<Keyboard className="size-4" />} onClick={() => openShortcutsHelp()}>
          {supportMessages.t('shortcuts.all')}
        </Button>
      }
    >
      <ListGroup aria-label={supportMessages.t('shortcuts.title')}>
        {KEY_SHORTCUTS.map((s) => (
          <ListRow key={s.keys} title={supportMessages.t(`key.${s.label}`)} meta={<ShortcutKeys keys={s.keys} />} />
        ))}
      </ListGroup>
    </ListSection>
  );
}

function ReportSection({ serverVersion, email }: { serverVersion: string | null; email: string | null }) {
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
  const [text, setText] = useState<string | null>(null);
  const value = text ?? generated;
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
    <div id={REPORT_ID} className="scroll-mt-4">
      <ListSection title={supportMessages.t('report.cardTitle')} description={supportMessages.t('report.cardDescription')}>
        <SettingsWell
          actions={
            <>
              {text !== null && (
                <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setText(null)}>
                  {supportMessages.t('report.reset')}
                </Button>
              )}
              {email && (
                <Button
                  variant="outline"
                  icon={<Mail className="size-4" />}
                  onClick={() => openMail(`mailto:${email}?subject=${encodeURIComponent(supportMessages.t('report.title'))}&body=${encodeURIComponent(value)}`)}
                >
                  {supportMessages.t('report.email')}
                </Button>
              )}
              <Button variant="primary" icon={<Copy className="size-4" />} onClick={copy}>
                {supportMessages.t('report.copy')}
              </Button>
            </>
          }
        >
          <label htmlFor={fieldId} className="sr-only">
            {supportMessages.t('report.field')}
          </label>
          <Textarea id={fieldId} value={value} onChange={(e) => setText(e.target.value)} rows={17} spellCheck={false} className="font-mono text-xs leading-5" />
        </SettingsWell>
      </ListSection>
    </div>
  );
}

type SupportTab = 'help' | 'report';

export function SupportPage() {
  const health = useQuery({ queryKey: SERVER_HEALTH_KEY, queryFn: fetchServerHealth, retry: false, staleTime: 30_000 });
  const support = health.data?.support ?? null;
  const tab: SupportTab = useRouterState({ select: (s) => ((s.location.search as Record<string, unknown>)['tab'] === 'report' || s.location.hash === REPORT_ID ? 'report' : 'help') });
  return (
    <div className="flex h-full min-h-0 flex-col">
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
        <div className="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
          {tab === 'report' ? (
            <ReportSection serverVersion={health.data?.version ?? null} email={support?.email ?? null} />
          ) : (
            <>
              {support && <ContactSection support={support} />}
              <WhatsNewSection />
              <ShortcutsSection />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function focusReport() {
  const section = document.getElementById(REPORT_ID);
  section?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  section?.querySelector('textarea')?.focus({ preventScroll: true });
}
