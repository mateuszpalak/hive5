# Rules: TypeScript

Applies to TypeScript code (Node and the browser). The project rules (for example `ARCHITECTURE.md`) take
precedence if they are more specific.

## Compiler and types
- `strict: true`, `noUncheckedIndexedAccess`, `noImplicitOverride`. We do not disable rules per file.
- **No `any`.** For external data use `unknown` + validation (zod) at the system boundary;
  derive the type from the schema: `type Input = z.infer<typeof inputSchema>`.
- Avoid `as` assertions. If you must, add a comment on why it is safe. Never `as unknown as`
  without a justification.
- Model states with a discriminated union instead of flags:
  ```ts
  type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; data: T };
  ```
  and check `switch` exhaustiveness with `const _exhaustive: never = value`.
- `interface` for object shapes, `type` for unions and compositions. Export types with `import type`.
- Prefer `readonly` and immutable updates for shared data.

## Style
- Formatting: Prettier (defaults), linter: ESLint with `@typescript-eslint/recommended-type-checked`.
- Names: `camelCase` variables/functions, `PascalCase` types/components, `SCREAMING_SNAKE` module
  constants. Functions returning a boolean: `is/has/can…`.
- Small modules with one responsibility; named exports (no `export default` except where
  the framework requires it).
- No `enum` and `namespace`: use literal unions and `as const` objects.

## Asynchrony and errors
- Always `await` or explicitly `void promise` (the `no-floating-promises` rule).
- Throw an `Error` (or a subclass with a `code` field), never strings. Do not swallow exceptions:
  log them with context or pass them on.
- Parallelism with `Promise.all` only for independent operations; for large collections limit
  the concurrency.
- Pass an `AbortSignal` to long operations (fetch, queries, processes).

## Node / backend
- ESM, imports with the `.ts` extension where the project runs TS natively.
- Configuration through environment variables validated at startup; no `process.env` scattered
  around the code.
- SQL only parameterised (tagged templates); dates as ISO 8601 in the API.

## React
- Function components, hooks following the rules; server state in TanStack Query, not in `useState`.
- Query keys prefixed with the module; invalidation after a mutation/event.
- Accessibility: semantic elements, form labels, keyboard support, contrast in both themes.
- UI texts in one place (the project's i18n catalog, or the component when there is none), easy to find.

## Tests
- Vitest; tests next to the code (`*.test.ts`). Test the behaviour of the module's public API.
- No network in tests: inject dependencies (fetch, clock, client).
- Test names describe the behaviour: `it('rejects an invoice with a negative amount')`.
