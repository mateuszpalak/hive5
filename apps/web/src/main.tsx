import '@/lib/zod-without-eval';
import '@/app/first-run/consume-setup-link';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { platform } from '@/platform';
import { queryClient } from '@/lib/query';
import { announceAppReady } from '@/lib/boot';
import { applyTheme } from '@/lib/theme';
import { installBackspaceGuard } from '@/lib/shortcuts';
import { LocaleRoot } from '@/lib/i18n/LocaleRoot';
import { Toaster } from '@/ui';
import { router } from '@/app/router';
import './styles.css';

applyTheme();
installBackspaceGuard();

await platform.init();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <QueryClientProvider client={queryClient}>
        <LocaleRoot>
          <RouterProvider router={router} />
          <Toaster />
        </LocaleRoot>
      </QueryClientProvider>
    </MotionConfig>
  </StrictMode>,
);

announceAppReady(() => void platform.revealWindow());
