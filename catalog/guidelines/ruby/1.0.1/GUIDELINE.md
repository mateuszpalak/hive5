# Rules: Ruby

Applies to Ruby ≥ 3.3 (and Rails ≥ 7.1, if used).

## Tools
- `rubocop` (with `rubocop-rails`, `rubocop-rspec`, `rubocop-performance`) in CI; autocorrect before
  a commit.
- `bundler` with a pinned `Gemfile.lock`; `bundle audit` in CI.
- Types: Sorbet or RBS for new, key domain modules (gradually).

## Style
- `# frozen_string_literal: true` at the top of files.
- Names: `snake_case` for methods/variables, `CamelCase` for classes/modules, `SCREAMING_SNAKE_CASE` for constants;
  predicate methods with `?`, dangerous ones with `!`.
- Short methods (≤ 10 lines as a goal), one responsibility per class; service objects
  (`Invoices::Create.call(...)`) instead of fat models and controllers.
- Keyword arguments for > 2 arguments: `def call(user:, amount:, currency: "PLN")`.
- No monkey patching of standard library classes in application code.

## Rails
- Thin controllers: authorization (Pundit/ActionPolicy), parameters through `params.expect`/strong
  params, delegation to a service object.
- Queries: avoid N+1 (`includes`, `strict_loading`), indexes for new `where` conditions,
  scopes (`scope`) for repeated filters.
- Reversible migrations that are safe during a deploy (the `strong_migrations` gem); no model logic
  in migrations.
- ActiveRecord callbacks only for model data consistency; side effects (e-mail, webhook)
  in jobs after the commit (`after_commit`).
- Idempotent jobs (they may run twice), with retry limits.

## Errors and security
- Rescue specific exceptions (`rescue ActiveRecord::RecordNotFound`), never a bare `rescue => e`
  without re-raising or logging.
- No interpolation in SQL (`where("name = ?", name)`), no `html_safe`/`raw` on user data,
  no `send`/`constantize` on input.
- Secrets in credentials/environment variables.

## Tests
- RSpec: `describe` class/method, `context` "when …", `it` describes the behaviour.
- Minimal factories (FactoryBot); `let` instead of instance variables; no `allow_any_instance_of`.
- Request tests for the API, system tests for the key UI paths.
