import '@/lib/zod-without-eval';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { applyTheme } from '@/lib/theme';
import { setLocalePreference, storedLocalePreference } from '@/lib/i18n';
import { LocaleRoot } from '@/lib/i18n/LocaleRoot';
import { CompanionApp } from '@/app/companion/CompanionApp';
import './styles.css';

applyTheme();
window.addEventListener('storage', (e) => {
  if (e.key === 'hive.theme') applyTheme();
  if (e.key === 'hive.locale') setLocalePreference(storedLocalePreference() ?? 'system');
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <LocaleRoot>
        <CompanionApp />
      </LocaleRoot>
    </MotionConfig>
  </StrictMode>,
);
