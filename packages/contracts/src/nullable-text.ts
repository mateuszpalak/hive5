import { z } from 'zod';

export const nullableText = (max: number) =>
  z
    .string()
    .max(max * 4)
    .nullable()
    .transform((v) => (v === null ? null : v.slice(0, max)));
