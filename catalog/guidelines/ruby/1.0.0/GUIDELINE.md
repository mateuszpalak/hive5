# Zasady: Ruby

Dotyczy Ruby ≥ 3.3 (i Rails ≥ 7.1, jeśli używany).

## Narzędzia
- `rubocop` (z `rubocop-rails`, `rubocop-rspec`, `rubocop-performance`) w CI; autokorekta przed
  commitem.
- `bundler` z przypiętym `Gemfile.lock`; `bundle audit` w CI.
- Typy: Sorbet lub RBS dla nowych, kluczowych modułów domenowych (stopniowo).

## Styl
- `# frozen_string_literal: true` na początku plików.
- Nazwy `snake_case` metody/zmienne, `CamelCase` klasy/moduły, `SCREAMING_SNAKE_CASE` stałe;
  metody predykaty z `?`, niebezpieczne z `!`.
- Krótkie metody (≤ 10 linii jako cel), jedna odpowiedzialność na klasę; obiekty usługowe
  (`Invoices::Create.call(...)`) zamiast grubych modeli i kontrolerów.
- Słowa kluczowe dla > 2 argumentów: `def call(user:, amount:, currency: "PLN")`.
- Bez monkey patchingu klas bibliotek standardowych w kodzie aplikacji.

## Rails
- Kontrolery cienkie: autoryzacja (Pundit/ActionPolicy), parametry przez `params.expect`/strong
  params, delegacja do obiektu usługowego.
- Zapytania: unikaj N+1 (`includes`, `strict_loading`), indeksy dla nowych warunków `where`,
  zakresy (`scope`) dla powtarzalnych filtrów.
- Migracje odwracalne, bezpieczne przy wdrożeniu (gem `strong_migrations`); bez logiki modeli
  w migracjach.
- Callbacki ActiveRecord tylko dla spójności danych modelu — efekty uboczne (e-mail, webhook)
  w jobach po commicie (`after_commit`).
- Joby idempotentne (mogą wykonać się dwa razy), z limitami ponowień.

## Błędy i bezpieczeństwo
- Ratuj konkretne wyjątki (`rescue ActiveRecord::RecordNotFound`), nigdy gołe `rescue => e`
  bez ponownego rzucenia lub zalogowania.
- Bez interpolacji w SQL (`where("name = ?", name)`), bez `html_safe`/`raw` na danych użytkownika,
  bez `send`/`constantize` na wejściu.
- Sekrety w credentials/zmiennych środowiskowych.

## Testy
- RSpec: `describe` klasa/metoda, `context` „gdy …”, `it` opisuje zachowanie.
- Fabryki (FactoryBot) minimalne; `let` zamiast zmiennych instancyjnych; bez `allow_any_instance_of`.
- Testy requestów dla API, systemowe dla kluczowych ścieżek UI.
