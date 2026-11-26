# Zasady: Python

Dotyczy Pythona ≥ 3.12.

## Narzędzia
- Zależności i środowisko: `uv` (lub `poetry`), `pyproject.toml` jako jedyne źródło konfiguracji;
  zależności przypięte w lockfile.
- Formatowanie i lint: `ruff format` + `ruff check` (reguły co najmniej `E,F,I,B,UP,SIM,RUF`).
- Typy: `mypy --strict` lub `pyright` w trybie strict dla nowego kodu.

## Typy i struktury danych
- Adnotacje typów dla wszystkich funkcji publicznych; `from __future__ import annotations` nie
  jest potrzebne w 3.12+.
- Dane domenowe jako `@dataclass(frozen=True, slots=True)` lub modele Pydantic na granicy
  systemu (API, pliki, kolejki). Bez słowników „na wszystko”.
- `typing.Literal` / `enum.StrEnum` dla zamkniętych zbiorów wartości; `Protocol` dla interfejsów.
- Unikaj `Any`; dla danych z zewnątrz waliduj (Pydantic) zamiast rzutować.

## Styl i projekt
- PEP 8 przez ruff; nazwy `snake_case`, klasy `PascalCase`, stałe `UPPER_CASE`.
- Funkcje krótkie i czyste; efekty uboczne (I/O, sieć, czas) na brzegach i wstrzykiwane.
- Bez mutowalnych argumentów domyślnych (`def f(xs: list[str] | None = None)`).
- Ścieżki przez `pathlib.Path`; czas przez `datetime` ze strefą (`datetime.now(tz=UTC)`), nigdy
  naiwne daty.
- Konfiguracja z zmiennych środowiskowych (np. `pydantic-settings`), walidowana przy starcie.

## Błędy i logowanie
- Własne wyjątki dziedziczą po wspólnej bazie modułu; łap konkretne wyjątki, nigdy gołe `except:`.
- `raise NewError(...) from err` przy opakowywaniu.
- `logging` (lub `structlog`) z kontekstem; bez `print` w kodzie produkcyjnym; bez danych
  osobowych i sekretów w logach.

## Asynchroniczność
- `asyncio` tylko gdy cały stos jest asynchroniczny; nie blokuj pętli (`time.sleep`, synchroniczne
  I/O) — użyj `asyncio.to_thread`.
- Timeouty dla każdego wywołania sieciowego (`httpx` z `timeout=`).

## Bezpieczeństwo
- SQL przez parametry (SQLAlchemy / driver), nigdy f-stringi.
- `subprocess.run([...], check=True)` z listą argumentów, bez `shell=True`.
- Bez `pickle`/`yaml.load` na niezaufanych danych (`yaml.safe_load`).

## Testy
- `pytest`, fixtures zamiast setupów w klasach, `pytest.mark.parametrize` dla przypadków.
- Testy jednostkowe bez sieci i bazy; integracyjne na prawdziwej bazie w kontenerze.
- Pokrycie ważniejsze dla logiki domenowej niż dla kleju.
