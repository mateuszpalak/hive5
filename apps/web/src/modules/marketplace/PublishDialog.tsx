import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PublishDialogProps, VersionBump } from '@/shell';
import { Button, Dialog, Field, Select, Spinner, Textarea, toast } from '@/ui';
import { findOrgItem, publishToOrgMarketplace } from './publish';
import { publishMessages } from './publish.messages';
import { errorMessage } from '@hive/contracts';

export function PublishDialog({ kind, slug, name, build, onClose }: PublishDialogProps) {
  const { t } = publishMessages.useT();
  const qc = useQueryClient();
  const existing = useQuery({ queryKey: ['marketplace', 'org-item', kind, slug], queryFn: () => findOrgItem(kind, slug) });
  const [bump, setBump] = useState<VersionBump>('patch');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const current = existing.data?.latestPublished ?? null;

  const publish = async () => {
    setBusy(true);
    try {
      const payload = await build();
      const res = await publishToOrgMarketplace(payload, { bump, notes });
      toast.success(t('done', { name, version: res.version }), { description: t('doneBody') });
      void qc.invalidateQueries({ queryKey: ['marketplace'] });
      onClose();
    } catch (err) {
      toast.error(t('failed'), { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('title')}
      description={t('description', { name, slug })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={existing.isLoading} onClick={() => void publish()}>
            {t('button')}
          </Button>
        </>
      }
    >
      {existing.isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {current ? (
            <Field label={t('version')} help={t('lastVersion', { version: current })}>
              {(p) => (
                <Select {...p} value={bump} onChange={(e) => setBump(e.target.value as VersionBump)}>
                  <option value="patch">{t('patch')}</option>
                  <option value="minor">{t('minor')}</option>
                  <option value="major">{t('major')}</option>
                </Select>
              )}
            </Field>
          ) : (
            <p className="text-sm text-muted">{t('first')}</p>
          )}
          <Field label={t('changes')}>{(p) => <Textarea {...p} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('changesPlaceholder')} />}</Field>
        </div>
      )}
    </Dialog>
  );
}
