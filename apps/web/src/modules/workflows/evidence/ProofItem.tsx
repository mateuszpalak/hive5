import { ExternalLink, FileText, SquareTerminal, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EvidenceProof } from '@hive/contracts';
import { apiUrl, platform, useAttachmentSrc } from '@/shell';
import { ExternalAnchor } from '@/ui';
import { evidenceMessages } from './messages';

const { t } = evidenceMessages;
const LINK = 'text-link underline-offset-2 hover:underline break-all';

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted">
      {icon}
      <div className="min-w-0 flex-1 space-y-1">{children}</div>
    </div>
  );
}

export function CiResult({ proof }: { proof: Extract<EvidenceProof, { kind: 'ci' }> }) {
  return (
    <Row icon={<Workflow aria-hidden />}>
      <p>
        {proof.url ? (
          <ExternalAnchor href={proof.url} className={LINK}>
            {t('ciCheck', { name: proof.check })}
          </ExternalAnchor>
        ) : (
          t('ciCheck', { name: proof.check })
        )}
        {': '}
        {t(`ci.${proof.state}`)}
      </p>
      {proof.state !== 'unknown' && !proof.sameVersion && <p className="text-small text-muted">{t('ciOtherVersion')}</p>}
    </Row>
  );
}

function FileProof({ proof }: { proof: Extract<EvidenceProof, { kind: 'file' }> }) {
  const media = proof.mimeType.startsWith('image/') || proof.mimeType.startsWith('video/');
  const { src, error } = useAttachmentSrc(media ? proof.url : null);
  const name = platform.isNative ? (
    <span className="break-all">{media ? proof.name : `${proof.name} (${t('openInBrowser')})`}</span>
  ) : (
    <a href={apiUrl(proof.url)} target="_blank" rel="noopener noreferrer" className={LINK}>
      {proof.name}
    </a>
  );
  return (
    <Row icon={<FileText aria-hidden />}>
      <p>{name}</p>
      {error && <p className="text-small text-muted">{t('fileFailed')}</p>}
      {src && proof.mimeType.startsWith('image/') && <img src={src} alt={proof.name} loading="lazy" className="max-h-80 max-w-full rounded-md border border-line object-contain" />}
      {src && proof.mimeType.startsWith('video/') && <video src={src} controls preload="metadata" aria-label={proof.name} className="max-h-80 max-w-full rounded-md border border-line" />}
    </Row>
  );
}

export function ProofItem({ proof }: { proof: EvidenceProof }) {
  switch (proof.kind) {
    case 'command':
      return (
        <Row icon={<SquareTerminal aria-hidden />}>
          <p>
            <code className="font-mono text-xs break-all">{proof.command}</code>{' '}
            <span className="text-muted">{proof.exitCode === null ? t('noExitCode') : t('exitCode', { code: proof.exitCode })}</span>
          </p>
          {proof.output && <pre className="max-h-48 overflow-auto rounded-md bg-raised px-3 py-2 font-mono text-xs whitespace-pre-wrap break-words">{proof.output}</pre>}
        </Row>
      );
    case 'link':
      return (
        <Row icon={<ExternalLink aria-hidden />}>
          <p>
            <ExternalAnchor href={proof.url} className={LINK}>
              {proof.label ? `${proof.label} (${new URL(proof.url).host})` : proof.url}
            </ExternalAnchor>
          </p>
        </Row>
      );
    case 'ci':
      return <CiResult proof={proof} />;
    case 'file':
      return <FileProof proof={proof} />;
  }
}
