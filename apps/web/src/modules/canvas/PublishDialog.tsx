import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { CanvasDocument, Id } from '@hive/contracts';
import { Button, Dialog, Field, Input, Select, toast } from '@/ui';
import { usePublish } from './api';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

/** "Publish to knowledge": creates (first time) or updates the knowledge doc of the canvas. */
export function PublishDialog({ open, onClose, channelId, canvas, defaultTitle }: { open: boolean; onClose: () => void; channelId: Id; canvas: CanvasDocument; defaultTitle: string }) {
  const publish = usePublish(channelId);
  const navigate = useNavigate();
  const [title, setTitle] = useState(canvas.title || defaultTitle);
  const [scope, setScope] = useState<'auto' | 'org' | 'project'>('auto');
  useEffect(() => {
    if (open) {
      setTitle(canvas.title || defaultTitle);
      setScope('auto');
    }
  }, [open, canvas.title, defaultTitle]);
  const again = canvas.publishedDocId !== null;

  const submit = () =>
    publish.mutate(
      { ...(title.trim() ? { title: title.trim() } : {}), ...(scope !== 'auto' ? { scope } : {}) },
      {
        onSuccess: ({ doc }) => {
          onClose();
          toast.success(doc.created ? t('publish.created') : t('publish.updated', { version: doc.version }), {
            description: doc.title,
            action: { label: t('publish.open'), onClick: () => void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } }) },
          });
        },
        onError: (err) => toast.error(t('publish.failed'), { description: (err as Error).message }),
      },
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={again ? t('publish.updateTitle') : t('publish.title')}
      description={again ? t('publish.updateDescription') : t('publish.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={publish.isPending} onClick={submit}>
            {again ? t('publish.update') : t('publish.publish')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t('publish.docTitle')}>{(p) => <Input {...p} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label={t('publish.scope')} help={again ? t('publish.scopeKeep') : t('publish.scopeHelp')}>
          {(p) => (
            <Select {...p} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="auto">{again ? t('publish.keep') : t('publish.auto')}</option>
              <option value="org">{t('publish.org')}</option>
              <option value="project">{t('publish.project')}</option>
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}
