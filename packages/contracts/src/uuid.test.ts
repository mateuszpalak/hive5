import { describe, expect, it } from 'vitest';
import { isUuid, uuidOrNull } from './uuid.ts';

const V4 = '9b2f0c1e-5d4a-4c3b-8f7e-1a2b3c4d5e6f';
const NIL = '00000000-0000-0000-0000-000000000000';
const MAX = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

describe('isUuid', () => {
  it.each([
    ['v1', 'c232ab00-9414-11ec-b3c8-9f6bdeced846'],
    ['v4', V4],
    ['v5', '2ed6657d-e927-568b-95e1-2665a8aea6a2'],
    ['v7', '017f22e2-79b0-7cc3-98c4-dc0c0c07398f'],
    ['nil', NIL],
    ['max', MAX],
    ['another variant', '11111111-1111-1111-1111-111111111111'],
    ['upper case', V4.toUpperCase()],
  ])('accepts %s', (_name, id) => {
    expect(isUuid(id)).toBe(true);
    expect(uuidOrNull(id)).toBe(id);
  });

  it.each([['-'.repeat(36)], ['0'.repeat(36)], [V4.replaceAll('-', '')], [`{${NIL}}`], [`${NIL}\n`], [` ${NIL}`], [`${NIL}0`], ['']])('refuses the text %j', (text) => {
    expect(isUuid(text)).toBe(false);
    expect(uuidOrNull(text)).toBeNull();
  });

  it.each([[null], [undefined], [42], [{}], [[NIL]]])('refuses the value %j', (value) => {
    expect(isUuid(value)).toBe(false);
  });
});
