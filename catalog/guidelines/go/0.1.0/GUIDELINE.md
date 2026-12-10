# Rules: Go

Applies to Go ≥ 1.23. Basis: *Effective Go* and *Go Code Review Comments*.

## Tools
- `gofmt`/`goimports` are mandatory; `go vet` and `golangci-lint` (among others `errcheck`, `staticcheck`,
  `gosec`, `revive`) in CI.
- Modules with pinned versions; `go mod tidy` before a commit.

## Structure
- Packages named with a noun, short, no `util`/`common`. Internal code in `internal/`.
- `cmd/<app>/main.go` only wires the dependencies; the logic lives in packages.
- Interfaces are defined by the **consumer** and are small (1–3 methods). Return structs, accept interfaces.

## Errors
- An error is a value: always check it, never `_ =` for an error without a comment.
- Wrap with context: `fmt.Errorf("load invoice %s: %w", id, err)`; compare with
  `errors.Is/As`. Sentinel errors as `var ErrNotFound = errors.New("not found")`.
- `panic` only for programmer errors (impossible states), never for input errors.
- Error messages in lower case, without a full stop.

## Concurrency
- Every goroutine has a clear end: `context.Context` as the first argument, `errgroup` for groups.
- Do not start goroutines in libraries without a way to stop them.
- Protect shared state with `sync.Mutex` or channels: one or the other, consistently.
  Tests with `-race` in CI.
- Timeouts: `context.WithTimeout` for network calls and database queries.

## Style
- Short names in a small scope (`i`, `r`), descriptive ones in a large scope. Acronyms in capitals (`userID`,
  `HTTPClient`).
- Early `return` instead of nested `else`.
- Doc comments for exported symbols start with their name.
- Zero values should be useful; `NewX` constructors only when initialisation is needed.

## Security and operations
- `database/sql` with placeholders; `exec.CommandContext` with an argument list.
- `http.Server` with `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout` set.
- Structured logging (`log/slog`), without secrets.

## Tests
- Table tests with `t.Run`, `t.Parallel()` where safe; helpers with `t.Helper()`.
- `httptest` for HTTP, fake implementations of small interfaces instead of mocking frameworks.
- Golden files in `testdata/`.
