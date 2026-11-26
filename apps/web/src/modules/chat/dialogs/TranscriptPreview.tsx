import { Spinner } from '@/ui';
import { plural } from '../format';
import { MessageBody } from '../components/MessageBody';

export function TranscriptPreview({ loading, markdown, count }: { loading: boolean; markdown: string | undefined; count: number | undefined }) {
  return (
    <div className="rounded-xl border border-border bg-surface-2/60">
      <div className="border-b border-border px-3 py-1.5 text-xs font-medium text-muted">
        Kontekst: {count ?? '…'} {plural(count ?? 0, 'wiadomość', 'wiadomości', 'wiadomości')}
      </div>
      <div className="max-h-48 overflow-y-auto px-3 py-2 scrollbar-thin">
        {loading ? <Spinner /> : <MessageBody body={markdown ?? ''} className="text-sm text-muted" />}
      </div>
    </div>
  );
}
