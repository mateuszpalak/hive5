import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import { findOrgItem, publishToOrgMarketplace, type PublishPayload, type VersionBump } from '@/lib/publish';
import { Button, Dialog, Field, Select, Spinner, Textarea, toast } from '@/ui';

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
        <span className="hidden sm:inline">Opublikuj</span>
      </Button>
      {open && <PublishDialog kind={kind} slug={slug} name={name} build={build} onClose={() => setOpen(false)} />}
    </>
  );
}

function PublishDialog({ kind, slug, name, build, onClose }: { kind: PublishPayload['kind']; slug: string; name: string; build: () => Promise<PublishPayload> | PublishPayload; onClose: () => void }) {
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
      toast.success(`Opublikowano „${name}” ${res.version}`, { description: 'Element jest w Marketplace → Moje; inni mogą go zainstalować i aktualizować.' });
      void qc.invalidateQueries({ queryKey: ['marketplace'] });
      onClose();
    } catch (err) {
      toast.error('Nie udało się opublikować', { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Opublikuj w marketplace organizacji"
      description={`„${name}” (${slug}) — wersje są niemutowalne; zmiany publikujesz jako kolejną wersję.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={busy} disabled={existing.isLoading} onClick={() => void publish()}>
            Opublikuj
          </Button>
        </>
      }
    >
      {existing.isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {current ? (
            <Field label="Nowa wersja" help={`Ostatnio opublikowana: ${current}`}>
              {(p) => (
                <Select {...p} value={bump} onChange={(e) => setBump(e.target.value as VersionBump)}>
                  <option value="patch">Poprawka (patch)</option>
                  <option value="minor">Nowe możliwości (minor)</option>
                  <option value="major">Zmiana niezgodna wstecz (major)</option>
                </Select>
              )}
            </Field>
          ) : (
            <p className="text-sm text-muted">Pierwsza publikacja — wersja 0.1.0.</p>
          )}
          <Field label="Co się zmieniło">{(p) => <Textarea {...p} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opis zmian (changelog)" />}</Field>
        </div>
      )}
    </Dialog>
  );
}
