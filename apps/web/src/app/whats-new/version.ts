/**
 * D77: the running app version. One version for the desktop app and the web bundle: the build
 * injects `apps/desktop/package.json`'s version (the one the release tag must match) as
 * `__APP_VERSION__` (vite.config.ts, vitest.config.ts). `apps/web/package.json` carries the same
 * number and the release gate checks that they agree.
 */
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
