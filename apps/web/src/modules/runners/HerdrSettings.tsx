import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Device, DeviceHerdrSettings } from '@hive/contracts';
import { platform, useServerCapability, type LocalHerdrStatus } from '@/shell';
import { Switch, toast } from '@/ui';
import { useSetHerdr } from './api';

const OFF: DeviceHerdrSettings = { export: false, import: false };

/** `~/…` instead of the home folder: the path stays readable in one line */
function shortPath(p: string): string {
  return p.replace(/^\/(Users|home)\/[^/]+\//, '~/');
}

export type HerdrDiagnosis = { tone: 'ok' | 'warn' | 'muted'; text: string };

/**
 * One line about herdr on this computer, from the local daemon's `herdr.status`: which herdr was
 * found (herdr core of the Herdr app or the herdr TUI), where, its version, and what went wrong.
 */
export function herdrDiagnosis(s: LocalHerdrStatus | undefined, failed: boolean): HerdrDiagnosis | null {
  if (failed) return { tone: 'warn', text: 'Hive5 Core na tym komputerze nie podaje stanu herdr — zaktualizuj aplikację Hive5.' };
  if (!s || (!s.settings.export && !s.settings.import)) return null;
  if (!s.probes) return { tone: 'warn', text: 'Ta wersja Hive5 Core zna tylko starego herdr (TUI) — zaktualizuj aplikację Hive5, aby działała z aplikacją Herdr.' };
  const ok = s.probes.find((p) => p.ok);
  if (ok) {
    const what = ok.flavor === 'core' ? `herdr core${ok.version ? ` ${ok.version}` : ''}` : 'herdr (TUI)';
    const counts = `w herdr: ${s.exported} · z herdr: ${s.imported}`;
    return { tone: s.lastError ? 'warn' : 'ok', text: `${what} · ${shortPath(ok.socket)} · ${counts}${s.lastError ? ` · ${s.lastError}` : ''}` };
  }
  if (s.probes.length > 0) {
    const p = s.probes[0]!;
    return { tone: 'warn', text: `herdr nie odpowiada (${shortPath(p.socket)}): ${p.error ?? s.lastError ?? 'brak odpowiedzi'}` };
  }
  const where = (s.searched ?? []).map(shortPath).join(', ');
  return { tone: 'warn', text: `Nie znaleziono herdr${where ? ` (szukano: ${where})` : ''}. Uruchom aplikację Herdr.` };
}

/**
 * Does the server store herdr opt-ins? The `herdr` capability decides (PLQ-421); a server that does
 * not report capabilities (older than contract revision 1) is judged by the device payload: one
 * without herdr support (older than migration 803) leaves `device.herdr` out.
 */
export function serverStoresHerdr(capability: boolean | null, device: Pick<Device, 'herdr'>): boolean {
  return capability ?? device.herdr !== undefined;
}

/**
 * herdr (terminal workspace for coding agents) on a device, both directions opt-in. Stored on the
 * server (device setting); on a server without the `herdr` capability this computer's switches go
 * to its local Hive5 Core instead and the panel says the server needs an update.
 */
export function HerdrToggles({ device, here }: { device: Device; here: boolean }) {
  const setHerdr = useSetHerdr();
  const qc = useQueryClient();
  const serverSupports = serverStoresHerdr(useServerCapability('herdr'), device);
  const local = here && platform.core.available;
  const status = useQuery({
    queryKey: ['runners', 'local', 'herdr'],
    queryFn: () => platform.core.herdrStatus(),
    enabled: local,
    refetchInterval: 5000,
    retry: false,
  });
  const setLocal = useMutation({
    mutationFn: (next: DeviceHerdrSettings) => platform.core.configureHerdr(next),
    onSuccess: (s) => qc.setQueryData(['runners', 'local', 'herdr'], s),
  });
  const current = serverSupports ? (device.herdr ?? OFF) : (status.data?.settings ?? OFF);
  const pending = setHerdr.isPending || setLocal.isPending;
  const canSave = serverSupports || local;

  const save = (next: DeviceHerdrSettings) => {
    const done = () => toast.success(next.export || next.import ? 'Zapisano — urządzenie zastosuje to w ciągu kilku sekund' : 'Wyłączono integrację z herdr');
    const failed = (err: unknown) => toast.error('Nie udało się zapisać', { description: (err as Error).message });
    if (serverSupports) {
      setHerdr.mutate(
        { id: device.id, herdr: next },
        {
          onSuccess: () => {
            done();
            void qc.invalidateQueries({ queryKey: ['runners', 'local', 'herdr'] });
          },
          onError: failed,
        },
      );
    } else {
      setLocal.mutate(next, { onSuccess: done, onError: failed });
    }
  };

  const diagnosis = local ? herdrDiagnosis(status.data, status.isError) : null;
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label="Integracja z herdr">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2">
          <Switch checked={current.export} disabled={pending || !canSave} onChange={(v) => save({ ...current, export: v })} label="Pokaż sesje w herdr" />
          <span>
            Pokaż sesje w herdr
            <span className="block text-muted">Agenci Hive5 z tego urządzenia jako karty w herdr</span>
          </span>
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={current.import} disabled={pending || !canSave} onChange={(v) => save({ ...current, import: v })} label="Pokaż sesje z herdr" />
          <span>
            Pokaż sesje z herdr
            <span className="block text-muted">Agenci uruchomieni w herdr widoczni na Pulpicie (tylko dla Ciebie)</span>
          </span>
        </label>
      </div>
      {!serverSupports && (
        <p className="text-warning" role="note">
          {local
            ? 'Serwer Hive5 nie obsługuje jeszcze integracji z herdr — zaktualizuj serwer. Do tego czasu przełączniki działają tylko na tym komputerze: sesje Hive5 pojawią się w herdr, ale sesje z herdr nie trafią na Pulpit.'
            : 'Serwer Hive5 nie obsługuje jeszcze integracji z herdr — zaktualizuj serwer, aby ją włączyć.'}
        </p>
      )}
      {diagnosis && (
        <p className={diagnosis.tone === 'ok' ? 'text-muted' : 'text-warning'} data-testid="herdr-diagnosis">
          {diagnosis.text}
        </p>
      )}
    </div>
  );
}
