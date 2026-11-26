/**
 * Build the Hive Core daemon as the Tauri sidecar of the desktop app (docs/HIVE-CORE.md §12):
 * `cargo build --manifest-path crates/hive-core/Cargo.toml [--release] [--target <triple>]` and copy
 * it to `apps/desktop/src-tauri/binaries/hive-core-<triple>[.exe]` (universal-apple-darwin: both
 * macOS architectures merged with lipo). Skipped when the binary is newer than the crate sources.
 *
 *   npm run core:sidecar                                     # host triple, release build
 *   node scripts/build-core-sidecar.ts --target aarch64-apple-darwin
 *   node scripts/build-core-sidecar.ts --debug
 *
 * `npm run desktop:dev|desktop:build` do this on their own (apps/desktop/scripts/tauri.ts).
 */
import { buildSidecar, hostTriple } from '../apps/desktop/scripts/tauri.ts';

const args = process.argv.slice(2);
const i = args.indexOf('--target');
const triple = i >= 0 && args[i + 1] ? args[i + 1]! : hostTriple();
if (triple.includes('windows')) {
  console.error('hive-core: Windows (named pipe transport) is not supported yet');
  process.exit(2);
}
const path = buildSidecar(triple, !args.includes('--debug'));
console.log(path);
