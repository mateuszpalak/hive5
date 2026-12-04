import { consumeSetupLinkFromLocation } from './setup-token';

/**
 * PLQ-583 (D64): imported first by `main.tsx`, so the setup token leaves the address bar before
 * the router (or anything else) reads `window.location`.
 */
consumeSetupLinkFromLocation();
