import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { useFeature, type DeviceToolsSlotProps } from '@/shell';
import { HerdrToggles } from './HerdrSettings';
import { OrcaToggle } from './OrcaSettings';
import { RexToggles } from './RexSettings';

export function DeviceTools({ device, here }: DeviceToolsSlotProps) {
  const herdr = useFeature(PREVIEW_FEATURE_IDS.herdr);
  const orca = useFeature(PREVIEW_FEATURE_IDS.orca);
  const rex = useFeature(PREVIEW_FEATURE_IDS.rex);
  return (
    <>
      {herdr && <HerdrToggles device={device} here={here} />}
      {orca && <OrcaToggle device={device} />}
      {rex && <RexToggles device={device} />}
    </>
  );
}
