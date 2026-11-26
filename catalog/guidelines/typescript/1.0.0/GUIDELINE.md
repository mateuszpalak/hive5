# Zasady: TypeScript

Dotyczy kodu TypeScript (Node i przeglądarka). Zasady projektu (np. `ARCHITECTURE.md`) mają
pierwszeństwo, jeśli są bardziej szczegółowe.

## Kompilator i typy
- `strict: true`, `noUncheckedIndexedAccess`, `noImplicitOverride`. Nie wyłączamy reguł per plik.
- **Zakaz `any`.** Dla danych z zewnątrz używaj `unknown` + walidacji (zod) na granicy systemu;
  typ wyprowadzaj ze schematu: `type Input = z.infer<typeof inputSchema>`.
- Unikaj asercji `as`. Jeśli musisz — z komentarzem, dlaczego to bezpieczne. Nigdy `as unknown as`
  bez uzasadnienia.
- Modeluj stany unią dyskryminowaną zamiast flag:
  ```ts
  type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; data: T };
  ```
  i sprawdzaj kompletność `switch` przez `const _exhaustive: never = value`.
- `interface` dla kształtów obiektów, `type` dla unii i złożeń. Eksportuj typy przez `import type`.
- Preferuj `readonly` i niemutowalne aktualizacje dla danych współdzielonych.

## Styl
- Formatowanie: Prettier (domyślne), linter: ESLint z `@typescript-eslint/recommended-type-checked`.
- Nazwy: `camelCase` zmienne/funkcje, `PascalCase` typy/komponenty, `SCREAMING_SNAKE` stałe
  modułu. Funkcje zwracające boolean: `is/has/can…`.
- Małe moduły z jedną odpowiedzialnością; eksporty nazwane (bez `export default` poza
  wymaganiami frameworka).
- Bez `enum` i `namespace` — używaj unii literałów i obiektów `as const`.

## Asynchroniczność i błędy
- Zawsze `await` lub jawnie `void promise` (reguła `no-floating-promises`).
- Rzucaj `Error` (lub podklasy z polem `code`), nigdy stringów. Nie połykaj wyjątków —
  loguj z kontekstem albo przekaż dalej.
- Równoległość przez `Promise.all` tylko dla niezależnych operacji; dla dużych kolekcji limituj
  współbieżność.
- Przekazuj `AbortSignal` do długich operacji (fetch, zapytania, procesy).

## Node / backend
- ESM, importy z rozszerzeniem `.ts` tam, gdzie projekt uruchamia TS natywnie.
- Konfiguracja przez zmienne środowiskowe walidowane przy starcie; brak `process.env` rozsianego
  po kodzie.
- SQL wyłącznie parametryzowany (tagged templates); daty jako ISO 8601 w API.

## React
- Komponenty funkcyjne, hooki zgodne z regułami; stan serwera w TanStack Query, nie w `useState`.
- Klucze zapytań z prefiksem modułu; inwalidacja po mutacji/evencie.
- Dostępność: semantyczne elementy, etykiety formularzy, obsługa klawiatury, kontrast w obu motywach.
- Teksty UI po polsku, w jednym miejscu komponentu (łatwe do wyszukania).

## Testy
- Vitest; testy obok kodu (`*.test.ts`). Testuj zachowanie publicznego API modułu.
- Bez sieci w testach — wstrzykuj zależności (fetch, zegar, klienta).
- Nazwy testów opisują zachowanie: `it('odrzuca fakturę z ujemną kwotą')`.
