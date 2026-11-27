import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { platform } from '@/platform';
import { queryClient } from '@/lib/query';
import { applyTheme } from '@/lib/theme';
import { Toaster } from '@/ui';
import { router } from '@/app/router';
import './styles.css';

applyTheme();

await platform.init();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
);

// lets the startup splash (public/splash/splash.js) fade out once the UI has painted
requestAnimationFrame(() => {
  document.dispatchEvent(new Event('hive:app-ready'));
  void platform.revealWindow();
});
