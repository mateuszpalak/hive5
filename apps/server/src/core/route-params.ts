import type { z } from 'zod';

export function routeParams<S extends z.ZodType>(req: { params: unknown }, schema: S): z.output<S> {
  return schema.parse(req.params);
}
