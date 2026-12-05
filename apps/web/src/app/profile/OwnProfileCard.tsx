import { useMemo, useState, type FormEvent } from 'react';
import { Crown, ExternalLink, ImageIcon, LocateFixed, ShieldCheck, SmilePlus, User as UserIcon, X, type LucideIcon } from 'lucide-react';
import type { OrgRole, UpdateProfileBody, User } from '@hive/contracts';
import { ApiError } from '@/lib/api';
import { Avatar, Badge, Button, Field, Input, ListSection, Select, cn, personStatus, statusUntil, toast } from '@/ui';
import { useSession } from '../session';
import { useUpdateProfile } from './api';
import { ORG_ROLE_LABEL, STATUS_EXPIRY_LABEL, browserTimeZone, statusExpiry, timeZoneLabel, timeZones, toLocalInput, type StatusExpiryChoice } from './format';
import { openProfileCard } from './store';
import { profileMessages } from './messages';

const AVATAR_EMOJIS = ['🐝', '🦊', '🐼', '🦉', '🐙', '🐢', '🦄', '🐧', '🌻', '🌵', '🍀', '🍄', '🚀', '🎧', '☕', '🎨', '🧠', '🛠️', '⚡', '🌈'];
const STATUS_EMOJIS = ['💬', '📅', '🎧', '🏠', '🚆', '🌴', '🤒', '🍽️', '🎯', '🔕', '✈️', '🏖️', '🧑‍💻', '☕', '🌙', '🙏'];
const STATUS_PRESETS = [
  { emoji: '📅', id: 'meeting' },
  { emoji: '🎧', id: 'focus' },
  { emoji: '🏠', id: 'remote' },
  { emoji: '🌴', id: 'vacation' },
  { emoji: '🤒', id: 'sick' },
] as const;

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
  // only a real expiry (or keeping the saved one across an edit) is sent.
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
          className={cn('grid size-9 place-items-center rounded-lg text-lg transition-colors hover:bg-hover', value === e && 'bg-accent-soft ring-2 ring-accent/50 ring-inset hover:bg-accent-soft')}
        >
          {e}
        </button>
      ))}
    </div>
  );
}

/** Settings → "Overview and profile": what the team sees on the profile card. */
export function OwnProfileCard() {
  const { t } = profileMessages.useT();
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
    if (!draft.name.trim()) return setError({ field: 'name', message: t('own.nameRequired') });
    if (customInvalid) return setError({ field: 'statusExpiresAt', message: t('own.expiryInvalid') });
    if (!dirty) return;
    save.mutate(patch, {
      onSuccess: ({ user: u }) => {
        const next = draftOf(u);
        setBaseline(next);
        setDraft(next);
        setAvatarPicker(false);
        setStatusPicker(false);
        toast.success(t('own.saved'));
      },
      onError: (err) => {
        const issues = err instanceof ApiError && Array.isArray(err.details) ? (err.details as { path?: (string | number)[]; message?: string }[]) : [];
        const issue = issues[0];
        setError({ field: issue?.path?.[0] ? String(issue.path[0]) : null, message: issue?.message ?? (err as Error).message ?? t('own.saveFailed') });
      },
    });
  };

  const previewAvatar = draft.avatarEmoji || (user.avatarCustom ? null : user.avatarUrl);
  const fieldError = (f: string) => (error?.field === f ? error.message : undefined);
  const hasStatus = Boolean(draft.statusEmoji || draft.statusText.trim());

  return (
    <ListSection
      title={t('own.title')}
      description={t('own.description')}
      actions={
        <Button variant="ghost" icon={<ExternalLink className="size-4" />} onClick={(e) => openProfileCard({ kind: 'user', id: user.id }, e.currentTarget)}>
          {t('own.preview')}
        </Button>
      }
    >
      {/* the form sits in the faint well; its actions in the well's footer row (DESIGN.md "Settings sections") */}
      <form onSubmit={submit} noValidate className="rounded-xl bg-fill">
        <div className="space-y-5 p-4">
          {/* avatar */}
          <div className="flex flex-wrap items-center gap-4">
            <Avatar name={draft.name || user.name} src={previewAvatar} size="xl" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="truncate text-base font-semibold">{draft.name.trim() || user.name}</p>
                <Badge title={t('own.roleIn', { org: org.name })}>
                  <RoleIcon aria-hidden />
                  {ORG_ROLE_LABEL[org.role]} · {org.name}
                </Badge>
              </div>
              <p className="truncate text-sm text-muted">
                {user.email} <span className="text-subtle">{t('own.fromGoogle')}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" icon={<SmilePlus className="size-3.5" />} aria-expanded={avatarPicker} aria-controls="avatar-emoji-grid" onClick={() => setAvatarPicker((v) => !v)}>
                  {draft.avatarEmoji ? t('own.changeEmoji') : t('own.useEmoji')}
                </Button>
                {draft.avatarEmoji && (
                  <Button size="sm" variant="ghost" icon={<ImageIcon className="size-3.5" />} onClick={() => set('avatarEmoji', '')}>
                    {t('own.restorePhoto')}
                  </Button>
                )}
              </div>
              <p className="text-xs text-subtle">{draft.avatarEmoji ? t('own.avatarEmoji') : t('own.avatarGoogle')}</p>
            </div>
            {avatarPicker && (
              <div id="avatar-emoji-grid" className="w-full rounded-lg border border-border-faint bg-surface p-2">
                <EmojiGrid label={t('own.avatarEmojiGrid')} options={AVATAR_EMOJIS} value={draft.avatarEmoji} onPick={(e) => set('avatarEmoji', e)} />
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('own.name')} error={fieldError('name')}>
              {(p) => <Input {...p} value={draft.name} maxLength={80} autoComplete="name" onChange={(e) => set('name', e.target.value)} />}
            </Field>
            <Field label={t('own.jobTitle')} help={t('own.jobTitleHelp')} error={fieldError('title')}>
              {(p) => <Input {...p} value={draft.title} maxLength={80} autoComplete="organization-title" placeholder={t('own.jobTitlePlaceholder')} onChange={(e) => set('title', e.target.value)} />}
            </Field>
          </div>

          {/* status */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('own.status')}</legend>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label={draft.statusEmoji ? t('own.statusEmojiChange', { emoji: draft.statusEmoji }) : t('own.statusEmojiPick')}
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
                aria-label={t('own.statusText')}
                aria-invalid={Boolean(fieldError('statusText') || fieldError('statusEmoji')) || undefined}
                placeholder={t('own.statusPlaceholder')}
                onChange={(e) => set('statusText', e.target.value)}
                className="flex-1"
              />
              {(draft.statusEmoji || draft.statusText) && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('own.clearStatus')}
                  title={t('own.clearStatus')}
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
              <div id="status-emoji-grid" className="rounded-lg border border-border-faint bg-surface p-2">
                <EmojiGrid
                  label={t('own.statusEmojiGrid')}
                  options={STATUS_EMOJIS}
                  value={draft.statusEmoji}
                  onPick={(e) => {
                    set('statusEmoji', e);
                    setStatusPicker(false);
                  }}
                />
              </div>
            )}
            <div className="flex flex-wrap gap-1.5" aria-label={t('own.presets')} role="group">
              {STATUS_PRESETS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    set('statusEmoji', s.emoji);
                    set('statusText', t(`preset.${s.id}`));
                  }}
                  className="inline-flex h-control-sm items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-muted transition-colors hover:bg-hover hover:text-fg"
                >
                  <span aria-hidden>{s.emoji}</span>
                  {t(`preset.${s.id}`)}
                </button>
              ))}
            </div>
            {hasStatus && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label htmlFor="status-expiry" className="text-sm text-muted">
                  {t('own.clearAfter')}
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
                  {baseline.statusKeepAt && <option value="keep">{((until) => (until ? t('own.keepAsNow', { until }) : t('own.keep')))(statusUntil(baseline.statusKeepAt))}</option>}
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
                    aria-label={t('own.clearAt')}
                    value={draft.statusCustom ?? ''}
                    min={toLocalInput(new Date())}
                    aria-invalid={customInvalid || Boolean(fieldError('statusExpiresAt')) || undefined}
                    onChange={(e) => set('statusCustom', e.target.value)}
                    className="w-auto"
                  />
                )}
                {draft.statusExpiry && draft.statusExpiry !== 'never' && draft.statusExpiry !== 'keep' && !customInvalid && (
                  <span className="text-xs text-subtle">{t('own.visible', { until: statusUntil(statusExpiry(draft.statusExpiry, draft.statusCustom ?? '') ?? null) ?? '' })}</span>
                )}
              </div>
            )}
            {(fieldError('statusText') || fieldError('statusEmoji') || fieldError('statusExpiresAt')) && (
              <p className="text-xs text-danger">{fieldError('statusText') ?? fieldError('statusEmoji') ?? fieldError('statusExpiresAt')}</p>
            )}
          </fieldset>

          <Field label={t('timezone')} help={t('own.timezoneHelp')} error={fieldError('timezone')}>
            {(p) => (
              <div className="flex flex-wrap gap-2">
                <Select {...p} value={draft.timezone} onChange={(e) => set('timezone', e.target.value)} className="min-w-0 flex-1">
                  <option value="">{t('own.dontShow')}</option>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {timeZoneLabel(z, now)}
                    </option>
                  ))}
                </Select>
                {draft.timezone !== detected && (
                  <Button variant="outline" icon={<LocateFixed className="size-4" />} onClick={() => set('timezone', detected)}>
                    {t('own.setMine', { zone: detected.split('/').at(-1)?.replace(/_/g, ' ') ?? detected })}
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
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-faint px-4 py-3">
          {dirty && <span className="mr-auto text-xs text-muted">{t('own.unsaved')}</span>}
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setDraft(baseline)}>
            {t('own.undo')}
          </Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>
            {t('own.save')}
          </Button>
        </div>
      </form>
    </ListSection>
  );
}
