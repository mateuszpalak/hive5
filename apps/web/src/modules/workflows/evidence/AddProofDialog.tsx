import { useState } from 'react';
import { errorMessage, EVIDENCE_FILE_MAX_BYTES, EVIDENCE_FILE_MIME_TYPES, EVIDENCE_NOTE_MAX, isHttpUrl, type EvidenceCriterion, type EvidencePack } from '@hive/contracts';
import { Button, Dialog, Field, Input, Select, Textarea, toast } from '@/ui';
import { useAddEvidence } from './api';
import { evidenceMessages } from './messages';

const { t } = evidenceMessages;

export function AddProofDialog({ pack, criterion, onClose }: { pack: EvidencePack; criterion: EvidenceCriterion; onClose: () => void }) {
  const add = useAddEvidence(pack.runId);
  const [versionId] = useState(pack.version?.id ?? null);
  const [status, setStatus] = useState<'proven' | 'failed'>('proven');
  const [note, setNote] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const link = url.trim();
  const ready = (note.trim() || link || file) && (!link || isHttpUrl(link));
  const submit = async () => {
    try {
      await add.mutateAsync({ fields: { criterionKey: criterion.key, versionId, status, note: note.trim(), ...(link ? { url: link } : {}) }, file });
      toast.success(t('saved'));
      onClose();
    } catch (err) {
      toast.error(t('saveFailed'), { description: errorMessage(err) });
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('addProofFor', { id: criterion.id })}
      description={t('dialogHelp')}
      size="form"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={!ready} loading={add.isPending} onClick={() => void submit()}>
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm whitespace-pre-wrap text-muted">{criterion.text}</p>
        <Field label={t('result')}>
          {(p) => (
            <Select {...p} value={status} onChange={(e) => setStatus(e.target.value === 'failed' ? 'failed' : 'proven')}>
              <option value="proven">{t('entry.proven')}</option>
              <option value="failed">{t('entry.failed')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('note')}>{(p) => <Textarea {...p} rows={4} maxLength={EVIDENCE_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} data-autofocus />}</Field>
        <Field label={t('link')}>{(p) => <Input {...p} type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} />}</Field>
        <Field label={t('file')} help={t('fileHelp', { size: EVIDENCE_FILE_MAX_BYTES / 1024 / 1024 })}>
          {(p) => <Input {...p} type="file" accept={EVIDENCE_FILE_MIME_TYPES.join(',')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
      </div>
    </Dialog>
  );
}
