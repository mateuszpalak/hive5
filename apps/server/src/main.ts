import { buildApp } from './app.ts';
import { loadConfig, loadDotEnv, scrubSecretsFromEnv } from './core/config.ts';

loadDotEnv();
const config = loadConfig();
// secrets live in `config` from here on; children (git, claude) must not inherit them
scrubSecretsFromEnv();
const hive = await buildApp({ config });

await hive.app.listen({ host: config.host, port: config.port });
hive.log.info(
  { url: config.baseUrl, modules: hive.modules.names, plugins: hive.plugins.available().map((p) => `${p.slug}@${p.version}`), devLogin: config.allowDevLogin },
  'Hive5 server ready',
);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    hive.log.info({ signal }, 'shutting down');
    hive
      .close()
      .then(() => process.exit(0))
      .catch((err) => {
        hive.log.error({ err }, 'shutdown failed');
        process.exit(1);
      });
  });
}
