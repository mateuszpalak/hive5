# Zasady: Rust

Dotyczy Rust stable (edycja 2021/2024).

## Narzędzia
- `cargo fmt` i `cargo clippy --all-targets -- -D warnings` w CI; `cargo deny`/`cargo audit` dla
  zależności.
- `Cargo.lock` commitowany dla aplikacji; minimalne zestawy `features` zależności.

## Błędy
- Biblioteki: własny typ błędu (`thiserror`) z wariantami; aplikacje: `anyhow` z `.context()`.
- **Bez `unwrap()`/`expect()` w kodzie produkcyjnym** poza przypadkami niemożliwymi — wtedy
  `expect("dlaczego to niemożliwe")`.
- Propaguj `?`; nie zamieniaj błędów na `String`.

## Typy i API
- Nowe typy (`struct UserId(Uuid)`) dla identyfikatorów i jednostek — kompilator pilnuje pomyłek.
- Stany jako `enum` z danymi; dopasowania wyczerpujące bez `_ =>` dla enumów domenowych.
- Przyjmuj najogólniejsze referencje (`&str`, `&[T]`, `impl AsRef<Path>`), zwracaj typy posiadane.
- Implementuj standardowe cechy (`Debug`, `Clone`, `PartialEq`, `Display`, `From`) gdy mają sens;
  `#[must_use]` dla wyników, których nie wolno zignorować.
- Konstrukcja złożonych obiektów przez builder lub struktury opcji z `Default`.

## Własność i wydajność
- Unikaj zbędnych `clone()` — najpierw spróbuj pożyczania; `Arc` tylko przy realnym współdzieleniu.
- Iteratory zamiast ręcznych indeksów; alokacje poza gorącymi pętlami.
- Mierz przed optymalizacją (`criterion`, `cargo flamegraph`).

## `unsafe`
- Tylko gdy konieczne, w małych modułach z komentarzem `// SAFETY:` opisującym niezmienniki.
- Każde `unsafe` przechodzi przegląd drugiej osoby i ma testy (najlepiej z Miri).

## Asynchroniczność
- `tokio` jako runtime; nie blokuj wątku runtime (`spawn_blocking` dla CPU/IO synchronicznego).
- Anulowanie: zadania reagują na `CancellationToken`/zamknięcie kanału; timeouty `tokio::time::timeout`.
- Nie trzymaj `MutexGuard` przez `.await` (użyj `tokio::sync::Mutex` lub zawęź zasięg).

## Tauri (aplikacja desktop)
- Komendy `#[tauri::command]` walidują wejście i zwracają `Result<T, String>` z czytelnym błędem.
- Uprawnienia (capabilities) minimalne; bez dostępu do całego systemu plików.

## Testy
- Testy jednostkowe w `mod tests` obok kodu, integracyjne w `tests/`; doc-testy dla publicznego API.
- `proptest` dla parserów i logiki z wieloma przypadkami brzegowymi.
