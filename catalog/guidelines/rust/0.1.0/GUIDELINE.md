# Rules: Rust

Applies to stable Rust (edition 2021/2024).

## Tools
- `cargo fmt` and `cargo clippy --all-targets -- -D warnings` in CI; `cargo deny`/`cargo audit` for
  dependencies.
- `Cargo.lock` committed for applications; minimal dependency `features` sets.

## Errors
- Libraries: a custom error type (`thiserror`) with variants; applications: `anyhow` with `.context()`.
- **No `unwrap()`/`expect()` in production code** except in impossible cases, and then
  `expect("why this is impossible")`.
- Propagate with `?`; do not turn errors into `String`.

## Types and API
- Newtypes (`struct UserId(Uuid)`) for identifiers and units: the compiler catches mix-ups.
- States as an `enum` with data; exhaustive matches without `_ =>` for domain enums.
- Accept the most general references (`&str`, `&[T]`, `impl AsRef<Path>`), return owned types.
- Implement the standard traits (`Debug`, `Clone`, `PartialEq`, `Display`, `From`) when they make sense;
  `#[must_use]` for results that must not be ignored.
- Build complex objects through a builder or option structs with `Default`.

## Ownership and performance
- Avoid needless `clone()`: try borrowing first; `Arc` only for real sharing.
- Iterators instead of manual indexes; allocations outside hot loops.
- Measure before optimising (`criterion`, `cargo flamegraph`).

## `unsafe`
- Only when necessary, in small modules with a `// SAFETY:` comment describing the invariants.
- Every `unsafe` is reviewed by a second person and has tests (ideally with Miri).

## Asynchrony
- `tokio` as the runtime; do not block a runtime thread (`spawn_blocking` for synchronous CPU/IO).
- Cancellation: tasks react to a `CancellationToken`/a closed channel; timeouts with `tokio::time::timeout`.
- Do not hold a `MutexGuard` across `.await` (use `tokio::sync::Mutex` or narrow the scope).

## Tauri (desktop app)
- `#[tauri::command]` commands validate their input and return `Result<T, String>` with a readable error.
- Minimal permissions (capabilities); no access to the whole file system.

## Tests
- Unit tests in `mod tests` next to the code, integration tests in `tests/`; doc tests for the public API.
- `proptest` for parsers and logic with many edge cases.
