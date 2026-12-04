// PLQ-583: first, before the router reads the address: a setup link's token leaves the address bar
import '@/app/first-run/consume-setup-link';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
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
// PLQ-496: Backspace deletes text and never navigates (WebKit's legacy "Backspace = Back")
installBackspaceGuard();

await platform.init();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* PLQ-478: a language change re-renders the whole app (no reload) */}
      <LocaleRoot>
        <RouterProvider router={router} />
        <Toaster />
      </LocaleRoot>
    </QueryClientProvider>
  </StrictMode>,
);

// once the UI has painted: the startup splash (public/splash/splash.js) may fade out, and without a
// splash the desktop window is revealed now (the splash reveals it itself, before the app paints)
announceAppReady(() => void platform.revealWindow());
