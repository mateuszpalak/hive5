# Rules: Python

Applies to Python ≥ 3.12.

## Tools
- Dependencies and environment: `uv` (or `poetry`), `pyproject.toml` as the only source of configuration;
  dependencies pinned in the lockfile.
- Formatting and lint: `ruff format` + `ruff check` (at least the rules `E,F,I,B,UP,SIM,RUF`).
- Types: `mypy --strict` or `pyright` in strict mode for new code.

## Types and data structures
- Type annotations for all public functions; `from __future__ import annotations` is not
  needed in 3.12+.
- Domain data as `@dataclass(frozen=True, slots=True)` or Pydantic models at the system
  boundary (API, files, queues). No "catch-all" dictionaries.
- `typing.Literal` / `enum.StrEnum` for closed sets of values; `Protocol` for interfaces.
- Avoid `Any`; validate external data (Pydantic) instead of casting it.

## Style and design
- PEP 8 through ruff; names `snake_case`, classes `PascalCase`, constants `UPPER_CASE`.
- Short, pure functions; side effects (I/O, network, time) at the edges and injected.
- No mutable default arguments (`def f(xs: list[str] | None = None)`).
- Paths through `pathlib.Path`; time through `datetime` with a time zone (`datetime.now(tz=UTC)`), never
  naive dates.
- Configuration from environment variables (for example `pydantic-settings`), validated at startup.

## Errors and logging
- Custom exceptions inherit from a common module base; catch specific exceptions, never a bare `except:`.
- `raise NewError(...) from err` when wrapping.
- `logging` (or `structlog`) with context; no `print` in production code; no personal
  data or secrets in logs.

## Asynchrony
- `asyncio` only when the whole stack is asynchronous; do not block the loop (`time.sleep`, synchronous
  I/O): use `asyncio.to_thread`.
- Timeouts for every network call (`httpx` with `timeout=`).

## Security
- SQL through parameters (SQLAlchemy / driver), never f-strings.
- `subprocess.run([...], check=True)` with an argument list, without `shell=True`.
- No `pickle`/`yaml.load` on untrusted data (`yaml.safe_load`).

## Tests
- `pytest`, fixtures instead of setup in classes, `pytest.mark.parametrize` for cases.
- Unit tests without network and database; integration tests on a real database in a container.
- Coverage matters more for domain logic than for glue code.
