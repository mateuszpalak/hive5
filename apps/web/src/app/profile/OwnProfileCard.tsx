import { useMemo, useState, type FormEvent } from 'react';
import { Crown, ExternalLink, ImageIcon, LocateFixed, ShieldCheck, SmilePlus, User as UserIcon, X, type LucideIcon } from 'lucide-react';
import type { OrgRole, UpdateProfileBody, User } from '@hive/contracts';
import { ApiError } from '@/lib/api';
import { Avatar, Badge, Button, Card, CardHeader, Field, Input, Select, cn, personStatus, statusUntil, toast } from '@/ui';
import { useSession } from '../session';
import { useUpdateProfile } from './api';
import { ORG_ROLE_LABEL, STATUS_EXPIRY_LABEL, browserTimeZone, statusExpiry, timeZoneLabel, timeZones, toLocalInput, type StatusExpiryChoice } from './format';
import { openProfileCard } from './store';

const AVATAR_EMOJIS = ['🐝', '🦊', '🐼', '🦉', '🐙', '🐢', '🦄', '🐧', '🌻', '🌵', '🍀', '🍄', '🚀', '🎧', '☕', '🎨', '🧠', '🛠️', '⚡', '🌈'];
const STATUS_EMOJIS = ['💬', '📅', '🎧', '🏠', '🚆', '🌴', '🤒', '🍽️', '🎯', '🔕', '✈️', '🏖️', '🧑‍💻', '☕', '🌙', '🙏'];
const STATUS_PRESETS: { emoji: string; text: string }[] = [
  { emoji: '📅', text: 'Na spotkaniu' },
  { emoji: '🎧', text: 'Praca w skupieniu' },
  { emoji: '🏠', text: 'Praca zdalna' },
  { emoji: '🌴', text: 'Na urlopie' },
  { emoji: '🤒', text: 'Na zwolnieniu' },
];

/** the role chip is plain metadata: neutral, the icon tells the roles apart (PLQ-468, DESIGN.md: amber only waits for a person) */
const ROLE_ICON: Record<OrgRole, LucideIcon> = { owner: Crown, admin: ShieldCheck, member: UserIcon };

interface Draft {
  name: string;
  title: string;
  timezone: string;
  statusEmoji: string;
  statusText: string;
  /** F11: when the status ends ('keep' = the saved expiry; absent = never) */
  statusExpiry?: StatusExpiryChoice;
  /** `datetime-local` value for "Custom time…" */
  statusCustom?: string;
  /** the saved expiry (kept by 'keep') */
  statusKeepAt?: string | null;
  /** '' = Google photo */
  avatarEmoji: string;
}

function draftOf(u: User): Draft {
  // an expired status is no status (the server hides it too; this covers a stale session copy)
  const live = personStatus(u);
  return {
    name: u.name,
    title: u.title ?? '',
    timezone: u.timezone ?? '',
    statusEmoji: live?.emoji ?? '',
    statusText: live?.text ?? '',
    statusExpiry: live?.expiresAt ? 'keep' : 'never',
    statusCustom: '',
    statusKeepAt: live?.expiresAt ?? null,
    avatarEmoji: u.avatarCustom && u.avatarUrl ? u.avatarUrl : '',
  };
}

/** only what changed, in the PATCH /api/me/profile shape */
export function profilePatch(before: Draft, after: Draft, now: Date = new Date()): UpdateProfileBody {
  const out: UpdateProfileBody = {};
  if (after.name.trim() !== before.name.trim()) out.name = after.name.trim();
  if (after.title.trim() !== before.title.trim()) out.title = after.title.trim();
  if (after.timezone !== before.timezone) out.timezone = after.timezone || null;
  if (after.statusEmoji !== before.statusEmoji) out.statusEmoji = after.statusEmoji || null;
  if (after.statusText.trim() !== before.statusText.trim()) out.statusText = after.statusText.trim();
  if (after.avatarEmoji !== before.avatarEmoji) out.avatarEmoji = after.avatarEmoji || null;
  // F11: the expiry. A changed status without one lasts until changed (the server resets it), so
  // only a real expiry — or keeping the saved one across an edit — is sent.
  const hasStatus = Boolean(after.statusEmoji || after.statusText.trim());
  const contentChanged = 'statusEmoji' in out || 'statusText' in out;
  const choice = after.statusExpiry;
  if (hasStatus && choice) {
    const choiceChanged = choice !== before.statusExpiry || (choice === 'custom' && after.statusCustom !== before.statusCustom);
    if (choice === 'keep') {
      if (contentChanged && after.statusKeepAt) out.statusExpiresAt = after.statusKeepAt;
    } else if (choice === 'never') {
      if (choiceChanged && !contentChanged) out.statusExpiresAt = null;
    } else if (choiceChanged || contentChanged) {
      const at = statusExpiry(choice, after.statusCustom ?? '', now);
      if (at !== undefined) out.statusExpiresAt = at;
    }
  }
  return out;
}

function EmojiGrid({ label, options, value, onPick }: { label: string; options: string[]; value: string; onPick: (e: string) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((e) => (
        <button
          key={e}
          type="button"
          role="radio"
          aria-checked={value === e}
          aria-label={e}
          onClick={() => onPick(e)}
          className={cn(
            'grid size-9 place-items-center rounded-lg text-lg transition-colors hover:bg-surface-2',
            value === e && 'bg-accent-soft ring-2 ring-accent/50 ring-inset hover:bg-accent-soft',
          )}
        >
          {e}
        </button>
      ))}
    </div>
  );
}

/** Settings → "Overview and profile": what the team sees on the profile card. */
export function OwnProfileCard() {
  const { user, org } = useSession();
  const RoleIcon = ROLE_ICON[org.role];
  const save = useUpdateProfile();
  const saved = useMemo(() => draftOf(user), [user]);
  const [draft, setDraft] = useState<Draft>(saved);
  const [baseline, setBaseline] = useState<Draft>(saved);
  const [avatarPicker, setAvatarPicker] = useState(false);
  const [statusPicker, setStatusPicker] = useState(false);
  const [error, setError] = useState<{ field: string | null; message: string } | null>(null);
  // another tab / device saved the profile: take it over unless there are local edits
  if (saved !== baseline && JSON.stringify(saved) !== JSON.stringify(baseline)) {
    const untouched = JSON.stringify(draft) === JSON.stringify(baseline);
    setBaseline(saved);
    if (untouched) setDraft(saved);
  }

  const zones = useMemo(() => {
    const list = timeZones();
    return draft.timezone && !list.includes(draft.timezone) ? [draft.timezone, ...list] : list;
  }, [draft.timezone]);
  const now = useMemo(() => new Date(), []);
  const detected = browserTimeZone();
  const patch = profilePatch(baseline, draft);
  const customInvalid = Boolean(draft.statusEmoji || draft.statusText.trim()) && draft.statusExpiry === 'custom' && statusExpiry('custom', draft.statusCustom ?? '') === undefined;
  const dirty = Object.keys(patch).length > 0;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setError(null);
    setDraft((d) => ({ ...d, [k]: v }));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) return setError({ field: 'name', message: 'Podaj imię i nazwisko.' });
    if (customInvalid) return setError({ field: 'statusExpiresAt', message: 'Wybierz godzinę w przyszłości, o której status ma zniknąć.' });
    if (!dirty) return;
    save.mutate(patch, {
      onSuccess: ({ user: u }) => {
        const next = draftOf(u);
        setBaseline(next);
        setDraft(next);
        setAvatarPicker(false);
        setStatusPicker(false);
        toast.success('Zapisano profil');
      },
      onError: (err) => {
        const issues = err instanceof ApiError && Array.isArray(err.details) ? (err.details as { path?: (string | number)[]; message?: string }[]) : [];
        const issue = issues[0];
        setError({ field: issue?.path?.[0] ? String(issue.path[0]) : null, message: issue?.message ?? (err as Error).message ?? 'Nie udało się zapisać profilu.' });
      },
    });
  };

  const previewAvatar = draft.avatarEmoji || (user.avatarCustom ? null : user.avatarUrl);
  const fieldError = (f: string) => (error?.field === f ? error.message : undefined);
  const hasStatus = Boolean(draft.statusEmoji || draft.statusText.trim());

  return (
    <Card>
      <CardHeader
        title="Twój profil"
        description="Tak widzą Cię inni po kliknięciu Twojego imienia w czacie."
        actions={
          <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={(e) => openProfileCard({ kind: 'user', id: user.id }, e.currentTarget)}>
            Podgląd
          </Button>
        }
      />
      <form onSubmit={submit} noValidate>
        <div className="space-y-5 p-4">
          {/* avatar */}
          <div className="flex flex-wrap items-center gap-4">
            <Avatar name={draft.name || user.name} src={previewAvatar} size="xl" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="truncate text-base font-semibold">{draft.name.trim() || user.name}</p>
                <Badge title={`Twoja rola w organizacji ${org.name}`}>
                  <RoleIcon aria-hidden />
                  {ORG_ROLE_LABEL[org.role]} · {org.name}
                </Badge>
              </div>
              <p className="truncate text-sm text-muted">
                {user.email} <span className="text-subtle">· z konta Google</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" icon={<SmilePlus className="size-3.5" />} aria-expanded={avatarPicker} aria-controls="avatar-emoji-grid" onClick={() => setAvatarPicker((v) => !v)}>
                  {draft.avatarEmoji ? 'Zmień emoji' : 'Użyj emoji'}
                </Button>
                {draft.avatarEmoji && (
                  <Button size="sm" variant="ghost" icon={<ImageIcon className="size-3.5" />} onClick={() => set('avatarEmoji', '')}>
                    Przywróć zdjęcie z Google
                  </Button>
                )}
              </div>
              <p className="text-xs text-subtle">{draft.avatarEmoji ? 'Zdjęcie profilowe: emoji zamiast zdjęcia z Google.' : 'Zdjęcie profilowe z konta Google (albo inicjały, gdy go nie ma).'}</p>
            </div>
            {avatarPicker && (
              <div id="avatar-emoji-grid" className="w-full rounded-xl border border-border bg-surface-2/50 p-2">
                <EmojiGrid label="Emoji profilowe" options={AVATAR_EMOJIS} value={draft.avatarEmoji} onPick={(e) => set('avatarEmoji', e)} />
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Imię i nazwisko" error={fieldError('name')}>
              {(p) => <Input {...p} value={draft.name} maxLength={80} autoComplete="name" onChange={(e) => set('name', e.target.value)} />}
            </Field>
            <Field label="Stanowisko lub rola" help="Np. „Frontend developer”, „Product owner”." error={fieldError('title')}>
              {(p) => <Input {...p} value={draft.title} maxLength={80} autoComplete="organization-title" placeholder="Czym zajmujesz się w zespole?" onChange={(e) => set('title', e.target.value)} />}
            </Field>
          </div>

          {/* status */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Status</legend>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label={draft.statusEmoji ? `Emoji statusu: ${draft.statusEmoji}. Zmień` : 'Wybierz emoji statusu'}
                aria-expanded={statusPicker}
                aria-controls="status-emoji-grid"
                onClick={() => setStatusPicker((v) => !v)}
                className="text-lg"
              >
                {draft.statusEmoji || <SmilePlus className="size-4 text-muted" />}
              </Button>
              <Input
                value={draft.statusText}
                maxLength={100}
                aria-label="Treść statusu"
                aria-invalid={Boolean(fieldError('statusText') || fieldError('statusEmoji')) || undefined}
                placeholder="Co u Ciebie? Np. „Na urlopie do piątku”"
                onChange={(e) => set('statusText', e.target.value)}
                className="flex-1"
              />
              {(draft.statusEmoji || draft.statusText) && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Wyczyść status"
                  title="Wyczyść status"
                  onClick={() => {
                    set('statusEmoji', '');
                    set('statusText', '');
                  }}
                >
                  <X className="size-4" />
                </Button>
              )}
            </div>
            {statusPicker && (
              <div id="status-emoji-grid" className="rounded-xl border border-border bg-surface-2/50 p-2">
                <EmojiGrid
                  label="Emoji statusu"
                  options={STATUS_EMOJIS}
                  value={draft.statusEmoji}
                  onPick={(e) => {
                    set('statusEmoji', e);
                    setStatusPicker(false);
                  }}
                />
              </div>
            )}
            <div className="flex flex-wrap gap-1.5" aria-label="Gotowe statusy" role="group">
              {STATUS_PRESETS.map((s) => (
                <button
                  key={s.text}
                  type="button"
                  onClick={() => {
                    set('statusEmoji', s.emoji);
                    set('statusText', s.text);
                  }}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <span aria-hidden>{s.emoji}</span>
                  {s.text}
                </button>
              ))}
            </div>
            {hasStatus && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label htmlFor="status-expiry" className="text-sm text-muted">
                  Usuń status
                </label>
                <Select
                  id="status-expiry"
                  controlSize="sm"
                  value={draft.statusExpiry ?? 'never'}
                  onChange={(e) => {
                    const v = e.target.value as StatusExpiryChoice;
                    set('statusExpiry', v);
                    // "Custom time…" starts an hour from now, rounded to the quarter
                    if (v === 'custom' && !draft.statusCustom) {
                      const d = new Date(Date.now() + 60 * 60_000);
                      d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
                      set('statusCustom', toLocalInput(d));
                    }
                  }}
                  className="w-auto"
                >
                  {baseline.statusKeepAt && <option value="keep">{statusUntil(baseline.statusKeepAt)?.replace(/^do /, 'Jak teraz: do ') ?? 'Jak teraz'}</option>}
                  {(Object.keys(STATUS_EXPIRY_LABEL) as (keyof typeof STATUS_EXPIRY_LABEL)[]).map((k) => (
                    <option key={k} value={k}>
                      {STATUS_EXPIRY_LABEL[k]}
                    </option>
                  ))}
                </Select>
                {draft.statusExpiry === 'custom' && (
                  <Input
                    type="datetime-local"
                    controlSize="sm"
                    aria-label="Usuń status o"
                    value={draft.statusCustom ?? ''}
                    min={toLocalInput(new Date())}
                    aria-invalid={customInvalid || Boolean(fieldError('statusExpiresAt')) || undefined}
                    onChange={(e) => set('statusCustom', e.target.value)}
                    className="w-auto"
                  />
                )}
                {draft.statusExpiry && draft.statusExpiry !== 'never' && draft.statusExpiry !== 'keep' && !customInvalid && (
                  <span className="text-xs text-subtle">Widoczny {statusUntil(statusExpiry(draft.statusExpiry, draft.statusCustom ?? '') ?? null)}</span>
                )}
              </div>
            )}
            {(fieldError('statusText') || fieldError('statusEmoji') || fieldError('statusExpiresAt')) && (
              <p className="text-xs text-danger">{fieldError('statusText') ?? fieldError('statusEmoji') ?? fieldError('statusExpiresAt')}</p>
            )}
          </fieldset>

          <Field label="Strefa czasowa" help="Inni zobaczą Twój czas lokalny, zanim napiszą wieczorem." error={fieldError('timezone')}>
            {(p) => (
              <div className="flex flex-wrap gap-2">
                <Select {...p} value={draft.timezone} onChange={(e) => set('timezone', e.target.value)} className="min-w-0 flex-1">
                  <option value="">Nie pokazuj</option>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {timeZoneLabel(z, now)}
                    </option>
                  ))}
                </Select>
                {draft.timezone !== detected && (
                  <Button variant="outline" icon={<LocateFixed className="size-4" />} onClick={() => set('timezone', detected)}>
                    Ustaw moją ({detected.split('/').at(-1)?.replace(/_/g, ' ')})
                  </Button>
                )}
              </div>
            )}
          </Field>

          {error && !error.field && (
            <p role="alert" className="rounded-lg bg-danger-soft/60 px-3 py-2 text-sm text-danger">
              {error.message}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
          {dirty && <span className="mr-auto text-xs text-muted">Masz niezapisane zmiany.</span>}
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setDraft(baseline)}>
            Cofnij zmiany
          </Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>
            Zapisz profil
          </Button>
        </div>
      </form>
    </Card>
  );
}
