import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * typescript-eslint needs the TypeScript JS API, which TypeScript 7 (the root `typescript`, used by
 * `npm run typecheck`) no longer ships. This package depends on typescript 6 for the linter, and npm
 * nests it here next to typescript-eslint. `ts-api-utils` is hoisted to the root node_modules though
 * (nothing else conflicts with it), where `require('typescript')` would load TypeScript 7 — so point
 * its `typescript` import at the same TypeScript 6 the parser uses. Import this module first.
 */
const TS6_URL = pathToFileURL(createRequire(import.meta.url).resolve('typescript')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript' && context.parentURL?.includes('/node_modules/ts-api-utils/')) {
      return { url: TS6_URL, format: 'commonjs', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
