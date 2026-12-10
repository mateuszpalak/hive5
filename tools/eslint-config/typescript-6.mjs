import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const TS6_URL = pathToFileURL(createRequire(import.meta.url).resolve('typescript')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript' && context.parentURL?.includes('/node_modules/ts-api-utils/')) {
      return { url: TS6_URL, format: 'commonjs', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
