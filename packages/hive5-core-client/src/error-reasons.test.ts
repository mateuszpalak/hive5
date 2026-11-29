import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CoreRpcError } from './client.ts';
import { CORE_ERROR_REASONS, isCoreErrorReason, toCoreErrorReason } from './error-reasons.ts';
import { CORE_ERROR } from './protocol.ts';

const schemaPath = new URL('../../../crates/hive5-core/schema/hive5-core.openrpc.json', import.meta.url);

describe('CoreErrorReason', () => {
  it('mirrors the daemon ErrorReason enum in the OpenRPC schema', () => {
    const doc = JSON.parse(readFileSync(schemaPath, 'utf8')) as { components: { schemas: { ErrorReason: { enum: string[] } } } };
    expect([...CORE_ERROR_REASONS]).toEqual(doc.components.schemas.ErrorReason.enum);
  });

  it('narrows untrusted reasons; unknown strings from a newer daemon become unknown', () => {
    expect(isCoreErrorReason('not_controller')).toBe(true);
    expect(isCoreErrorReason('brand_new')).toBe(false);
    expect(toCoreErrorReason('brand_new')).toBe('unknown');
    expect(toCoreErrorReason(42)).toBe('unknown');
    expect(toCoreErrorReason(undefined)).toBeUndefined();
    expect(new CoreRpcError(CORE_ERROR.invalidState, 'x', { reason: 'session_exited' }).reason).toBe('session_exited');
    expect(new CoreRpcError(CORE_ERROR.invalidState, 'x', { reason: 'brand_new' }).reason).toBe('unknown');
    expect(new CoreRpcError(CORE_ERROR.internal, 'x').reason).toBeUndefined();
  });
});
