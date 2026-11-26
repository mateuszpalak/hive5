import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { CanvasDocument, Id } from '@hive/contracts';
import { Button, Dialog, Field, Input, Select, toast } from '@/ui';
import { usePublish } from './api';

/** „Opublikuj do wiedzy” — creates (first time) or updates the knowledge doc of the canvas. */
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
          toast.success(doc.created ? 'Opublikowano w bazie wiedzy' : `Zaktualizowano dokument w wiedzy (wersja ${doc.version})`, {
            description: doc.title,
            action: { label: 'Otwórz', onClick: () => void navigate({ to: '/knowledge/doc/$docId', params: { docId: doc.id } }) },
          });
        },
        onError: (err) => toast.error('Nie udało się opublikować', { description: (err as Error).message }),
      },
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={again ? 'Zaktualizować dokument w wiedzy?' : 'Opublikować do wiedzy?'}
      description={
        again
          ? 'Bieżąca treść dokumentu kanału trafi do opublikowanego wcześniej dokumentu jako jego nowa wersja.'
          : 'Powstanie dokument w bazie wiedzy, który zobaczą ludzie i agenci w wybranym zakresie. Kolejne publikacje zaktualizują ten sam dokument.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={publish.isPending} onClick={submit}>
            {again ? 'Aktualizuj' : 'Opublikuj'}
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
        <Field label="Tytuł dokumentu">{(p) => <Input {...p} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label="Zakres" help={again ? 'Domyślnie bez zmian.' : 'Domyślnie projekt kanału, a gdy kanał nie ma projektu — cała organizacja.'}>
          {(p) => (
            <Select {...p} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="auto">{again ? 'Bez zmian' : 'Automatycznie'}</option>
              <option value="org">Cała organizacja</option>
              <option value="project">Projekt kanału</option>
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}
