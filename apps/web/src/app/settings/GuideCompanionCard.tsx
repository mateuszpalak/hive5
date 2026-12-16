import { useId } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { COMPANION_SIZES, platform, type CompanionSettings, type CompanionSize } from '@/platform';
import { Button, ListGroup, ListSection, Select, SettingRow, Switch, toast } from '@/ui';
import { companionSettingsMessages } from './companion.messages';
import { errorMessage } from '@hive/contracts';

const KEY = ['platform', 'companion'] as const;

export function GuideCompanionCard() {
  const { t } = companionSettingsMessages.useT();
  const qc = useQueryClient();
  const sizeId = useId();
  const status = useQuery({ queryKey: KEY, queryFn: () => platform.companion.status() });
  const fail = (err: unknown) => toast.error(t('failed'), { description: errorMessage(err) });
  const save = useMutation({
    mutationFn: (next: CompanionSettings) => platform.companion.configure(next),
    onSuccess: (s) => qc.setQueryData(KEY, s),
    onError: fail,
  });
  const reset = useMutation({ mutationFn: () => platform.companion.resetPosition(), onSuccess: () => toast.success(t('resetDone')), onError: fail });
  const s = save.isPending && save.variables ? save.variables : status.data;
  if (!s) return null;
  return (
    <ListSection title={t('title')} description={t('description')}>
      <ListGroup aria-label={t('title')}>
        <SettingRow title={t('show')} description={t('showBody')} control={<Switch checked={s.enabled} onChange={(enabled) => save.mutate({ ...s, enabled })} label={t('show')} />} />
        <SettingRow
          className="pl-8"
          dimmed={!s.enabled}
          title={<label htmlFor={sizeId}>{t('size')}</label>}
          control={
            <Select id={sizeId} value={s.size} disabled={!s.enabled} onChange={(e) => save.mutate({ ...s, size: e.target.value as CompanionSize })} className="w-40">
              {COMPANION_SIZES.map((size) => (
                <option key={size} value={size}>
                  {t(`size.${size}`)}
                </option>
              ))}
            </Select>
          }
        />
        <SettingRow
          className="pl-8"
          dimmed={!s.enabled}
          title={t('position')}
          description={t('positionBody')}
          control={
            <Button variant="outline" icon={<RotateCcw className="size-4" />} disabled={!s.enabled} loading={reset.isPending} onClick={() => reset.mutate()}>
              {t('reset')}
            </Button>
          }
        />
      </ListGroup>
    </ListSection>
  );
}
