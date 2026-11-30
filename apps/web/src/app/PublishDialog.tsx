import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import { findOrgItem, publishToOrgMarketplace, type PublishPayload, type VersionBump } from '@/lib/publish';
import { Button, Dialog, Field, Select, Spinner, Textarea, toast } from '@/ui';
import { shellMessages } from './messages';

/**
 * "Publish in the organization marketplace": for agents, workflows and automations created in their
 * own modules. `build` serializes the definition when the user confirms (it may need lookups).
 */
export function PublishButton({
  kind,
  slug,
  name,
  build,
  disabledReason,
}: {
  kind: PublishPayload['kind'];
  slug: string;
  name: string;
  build: () => Promise<PublishPayload> | PublishPayload;
  disabledReason?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" icon={<Store className="size-4" />} onClick={() => setOpen(true)} disabled={Boolean(disabledReason)} title={disabledReason}>
        <span className="hidden sm:inline">{shellMessages.t('publish.button')}</span>
      </Button>
      {open && <PublishDialog kind={kind} slug={slug} name={name} build={build} onClose={() => setOpen(false)} />}
    </>
  );
}

function PublishDialog({ kind, slug, name, build, onClose }: { kind: PublishPayload['kind']; slug: string; name: string; build: () => Promise<PublishPayload> | PublishPayload; onClose: () => void }) {
  const { t } = shellMessages.useT();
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
      toast.success(t('publish.done', { name, version: res.version }), { description: t('publish.doneBody') });
      void qc.invalidateQueries({ queryKey: ['marketplace'] });
      onClose();
    } catch (err) {
      toast.error(t('publish.failed'), { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('publish.title')}
      description={t('publish.description', { name, slug })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={existing.isLoading} onClick={() => void publish()}>
            {t('publish.button')}
          </Button>
        </>
      }
    >
      {existing.isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {current ? (
            <Field label={t('publish.version')} help={t('publish.lastVersion', { version: current })}>
              {(p) => (
                <Select {...p} value={bump} onChange={(e) => setBump(e.target.value as VersionBump)}>
                  <option value="patch">{t('publish.patch')}</option>
                  <option value="minor">{t('publish.minor')}</option>
                  <option value="major">{t('publish.major')}</option>
                </Select>
              )}
            </Field>
          ) : (
            <p className="text-sm text-muted">{t('publish.first')}</p>
          )}
          <Field label={t('publish.changes')}>{(p) => <Textarea {...p} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('publish.changesPlaceholder')} />}</Field>
        </div>
      )}
    </Dialog>
  );
}
