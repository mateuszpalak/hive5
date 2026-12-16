import type { z } from 'zod';
import { parseRequest } from './errors.ts';

export function routeParams<S extends z.ZodType>(req: { params: unknown }, schema: S): z.output<S> {
  return parseRequest(schema, req.params);
}
