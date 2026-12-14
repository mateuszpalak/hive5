import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CircleAlert, Columns2, Eye, Pencil, TriangleAlert } from 'lucide-react';
import type { CanvasDocument } from '@hive/contracts';
import { Button, Input, Markdown, Tabs, Textarea, cn } from '@/ui';
import { DiffView } from './DiffView';
import type { Draft } from './draft';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export type EditorView = 'write' | 'preview' | 'split';

export interface CanvasEditorProps {
  draft: Draft;
  canvas: CanvasDocument;
  layout: 'panel' | 'page';
  view: EditorView;
  onView: (v: EditorView) => void;
  onChange: (d: Draft) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onMerge: () => void;
  remoteNewer: boolean;
  remoteNote: string;
  markers: boolean;
  tooLarge: boolean;
}

function Alert({ children }: { children: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 text-sm text-danger">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      {children}
    </p>
  );
}

export function CanvasEditor({ draft, canvas, layout, view, onView, onChange, onKeyDown, onMerge, remoteNewer, remoteNote, markers, tooLarge }: CanvasEditorProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [showRemote, setShowRemote] = useState(false);
  useEffect(() => {
    textarea.current?.focus();
  }, []);
  useEffect(() => {
    if (!remoteNewer) setShowRemote(false);
  }, [remoteNewer]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {remoteNewer && (
        <div role="status" className="card-quiet px-3 py-2.5 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="card-quiet-icon" aria-hidden>
              <TriangleAlert className="text-warning" />
            </span>
            <span className="min-w-0 flex-1">{remoteNote}</span>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowRemote((v) => !v)}>
                {showRemote ? t('hideChanges') : t('showChanges')}
              </Button>
              <Button size="sm" variant="outline" onClick={onMerge}>
                {t('mergeNow')}
              </Button>
            </div>
          </div>
          {showRemote && <DiffView className="mt-3" before={draft.baseBody} after={canvas.body} />}
        </div>
      )}
      {markers && <Alert>{t('markers')}</Alert>}
      {tooLarge && <Alert>{t('tooLarge')}</Alert>}
      <Input
        aria-label={t('titleLabel')}
        placeholder={t('titlePlaceholder')}
        value={draft.title}
        maxLength={200}
        onChange={(e) => onChange({ ...draft, title: e.target.value })}
        onKeyDown={onKeyDown}
      />
      <div className="flex items-center gap-2">
        <Tabs
          variant="pill"
          items={[
            { id: 'write', label: t('view.write'), icon: <Pencil /> },
            { id: 'preview', label: t('view.preview'), icon: <Eye /> },
            ...(layout === 'page' ? [{ id: 'split' as const, label: t('view.split'), icon: <Columns2 /> }] : []),
          ]}
          value={view}
          onChange={onView}
        />
      </div>
      <div className={cn('grid min-h-0 flex-1 gap-3', view === 'split' && 'md:grid-cols-2')}>
        {view !== 'preview' && (
          <Textarea
            ref={textarea}
            aria-label={t('bodyLabel')}
            className="min-h-[50vh] flex-1 resize-y font-mono text-sm leading-6"
            value={draft.body}
            onChange={(e) => onChange({ ...draft, body: e.target.value })}
            onKeyDown={onKeyDown}
            spellCheck
          />
        )}
        {view !== 'write' && (
          <div className="min-h-[50vh] overflow-auto rounded-xl bg-fill p-4 scrollbar-thin" aria-label={t('preview')}>
            {draft.body.trim() ? <Markdown>{draft.body}</Markdown> : <p className="text-sm text-muted">{t('previewEmpty')}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
