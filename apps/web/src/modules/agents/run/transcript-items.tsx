import { useState } from 'react';
import { AlertTriangle, Brain, CheckCircle2, ChevronDown, CircleSlash, Hand, ShieldCheck, Sparkles, Wrench } from 'lucide-react';
import { Badge, cn, Collapse, Markdown, Spinner } from '@/ui';
import { ApprovalCard } from '../ApprovalCard';
import { preview, pretty } from '../format';
import { splitToolName, type TranscriptItem } from '../transcript';
import type { AgentApproval } from '../types';
import { runMessages } from '../run.messages';

const { t, rich } = runMessages;

function ToolCall({ item }: { item: Extract<TranscriptItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const { name, server } = splitToolName(item.name);
  return (
    <div className="card-quiet text-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left" aria-expanded={open}>
        {item.done ? item.isError ? <AlertTriangle className="size-4 shrink-0 text-danger" /> : <Wrench className="size-4 shrink-0 text-muted" /> : <Spinner className="size-4 shrink-0" />}
        <span className="font-mono text-[13px] font-medium">{name}</span>
        {server && <Badge>{server}</Badge>}
        {item.done && item.isError && <Badge tone="danger">{t('error')}</Badge>}
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{preview(item.input, 100)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      <Collapse open={open}>
        <div className="space-y-2 border-t border-border-faint px-3 py-2">
          <div>
            <p className="mb-1 text-xs font-medium text-muted">{t('input')}</p>
            <pre className="max-h-64 overflow-auto rounded-lg bg-fill p-2 font-mono text-xs scrollbar-thin">{pretty(item.input)}</pre>
          </div>
          {item.done && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted">{item.isError ? t('error') : t('result')}</p>
              <pre className="max-h-80 overflow-auto rounded-lg bg-fill p-2 font-mono text-xs whitespace-pre-wrap scrollbar-thin">{pretty(item.output) || '–'}</pre>
            </div>
          )}
        </div>
      </Collapse>
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-2 text-left text-sm text-muted">
      <Brain className="mt-0.5 size-4 shrink-0" />
      <span className={cn('min-w-0 flex-1 whitespace-pre-wrap', !open && 'line-clamp-2')}>{text}</span>
    </button>
  );
}

export function Item({ item, pending, approvalsOnTop = false }: { item: TranscriptItem; pending: Map<string, AgentApproval>; approvalsOnTop?: boolean }) {
  switch (item.kind) {
    case 'text':
      return (
        <div className="card-quiet px-4 py-3">
          <Markdown>{item.text}</Markdown>
          {item.streaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-accent align-middle" aria-hidden />}
        </div>
      );
    case 'thinking':
      return <Thinking text={item.text} />;
    case 'tool':
      return <ToolCall item={item} />;
    case 'approval': {
      const approval = pending.get(item.requestId);
      if (approval && approvalsOnTop) {
        return (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Hand className="size-4 text-waiting-ink" /> {rich('page.approvalWaiting', { title: <span className="font-medium text-fg">{item.title}</span> })}
          </p>
        );
      }
      if (approval) return <ApprovalCard approval={approval} />;
      return (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Hand className="size-4" /> {rich('page.approvalDecided', { title: <span className="font-medium text-fg">{item.title}</span> })}
        </p>
      );
    }
    case 'auto_allowed':
      if (item.via === 'autonomy')
        return (
          <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
            <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {rich('page.autoDecided', { title: <span className="font-medium text-fg">{item.title}</span>, rule: item.rule })}
              {item.source ? ` (${item.source})` : ''}
            </span>
          </p>
        );
      return (
        <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {rich('page.allowedByRule', { title: <span className="font-medium text-fg">{item.title}</span>, rule: <span className="font-mono text-[13px]">{item.rule}</span> })}
          </span>
        </p>
      );
    case 'steer':
      return (
        <div className="ml-auto max-w-[85%] rounded-xl bg-fill px-4 py-2 text-sm">
          <p className="text-xs font-medium text-muted">{item.author ? t('page.steerBy', { author: item.author }) : t('page.steer')}</p>
          <p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      );
    case 'error':
      return (
        <p className="flex items-start gap-2 text-sm text-fg">
          <Badge tone="danger" className="mt-px shrink-0">
            {t('error')}
          </Badge>
          <span className="min-w-0 break-words">{item.message}</span>
        </p>
      );
    case 'done':
      return (
        <p className="flex items-center justify-center gap-2 py-2 text-xs text-muted">
          {item.status === 'succeeded' ? <CheckCircle2 className="size-4 text-success" /> : <CircleSlash className="size-4" />}
          {item.status === 'succeeded' ? t('page.done') : item.status === 'cancelled' ? t('page.cancelled') : t('page.failed')}
        </p>
      );
  }
}
