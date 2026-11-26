# Zasady: Go

Dotyczy Go ≥ 1.23. Podstawa: *Effective Go* i *Go Code Review Comments*.

## Narzędzia
- `gofmt`/`goimports` obowiązkowo; `go vet` i `golangci-lint` (m.in. `errcheck`, `staticcheck`,
  `gosec`, `revive`) w CI.
- Moduły z przypiętymi wersjami; `go mod tidy` przed commitem.

## Struktura
- Pakiety nazwane rzeczownikiem, krótko, bez `util`/`common`. Kod wewnętrzny w `internal/`.
- `cmd/<app>/main.go` tylko składa zależności; logika w pakietach.
- Interfejsy definiuje **konsument**, są małe (1–3 metody). Zwracaj struktury, przyjmuj interfejsy.

## Błędy
- Błąd to wartość: zawsze sprawdzaj, nigdy `_ =` dla błędu bez komentarza.
- Opakowuj z kontekstem: `fmt.Errorf("load invoice %s: %w", id, err)`; porównuj przez
  `errors.Is/As`. Błędy-sentinele jako `var ErrNotFound = errors.New("not found")`.
- `panic` tylko dla błędów programisty (niemożliwych stanów), nigdy dla błędów wejścia.
- Komunikaty błędów małą literą, bez kropki.

## Współbieżność
- Każda goroutyna ma jasny koniec: `context.Context` jako pierwszy argument, `errgroup` do grup.
- Nie startuj goroutyn w bibliotekach bez możliwości ich zatrzymania.
- Ochrona współdzielonego stanu przez `sync.Mutex` lub kanały — jedno albo drugie, spójnie.
  Testy z `-race` w CI.
- Timeouty: `context.WithTimeout` dla wywołań sieciowych i zapytań do bazy.

## Styl
- Nazwy krótkie w małym zasięgu (`i`, `r`), opisowe w dużym. Akronimy wielkimi literami (`userID`,
  `HTTPClient`).
- Wczesny `return` zamiast zagnieżdżonych `else`.
- Komentarze dokumentacyjne dla eksportowanych symboli zaczynają się od ich nazwy.
- Zero values powinny być użyteczne; konstruktory `NewX` tylko gdy potrzebna inicjalizacja.

## Bezpieczeństwo i operacje
- `database/sql` z placeholderami; `exec.CommandContext` z listą argumentów.
- `http.Server` z ustawionymi `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`.
- Logowanie strukturalne (`log/slog`), bez sekretów.

## Testy
- Testy tablicowe z `t.Run`, `t.Parallel()` gdzie bezpieczne; helpery z `t.Helper()`.
- `httptest` dla HTTP, fałszywe implementacje małych interfejsów zamiast frameworków mockujących.
- Golden files w `testdata/`.
