import { useState } from 'react';
import { useMediaQuery } from '@/shell';
import { Tabs } from '@/ui';
import { reviewMessages } from './messages';
import type { DiffMode } from './ResultDiffView';

const { t } = reviewMessages;

const MODE_KEY = 'hive.agents.reviewDiffMode';
const SPLIT_FITS_QUERY = '(min-width: 768px)';

function storedMode(): DiffMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'split' ? 'split' : 'unified';
  } catch {
    return 'unified';
  }
}

export function useDiffMode() {
  const [mode, setMode] = useState<DiffMode>(storedMode);
  const splitFits = useMediaQuery(SPLIT_FITS_QUERY, true);
  const change = (next: DiffMode) => {
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
  };
  const picker = splitFits ? (
    <Tabs<DiffMode>
      variant="segmented"
      items={[
        { id: 'unified', label: t('panel.unified') },
        { id: 'split', label: t('panel.split') },
      ]}
      value={mode}
      onChange={change}
    />
  ) : null;
  return { mode: splitFits ? mode : ('unified' as const), picker };
}
