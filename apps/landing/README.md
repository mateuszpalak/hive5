# Hive5 — landing page

Statyczna strona produktu (PL/EN) z przyciskami pobierania (na razie „wkrótce”) i linkiem do repozytorium, hostowana jako Cloudflare Worker ze statycznymi plikami (https://hive5.run, www.hive5.run).

- `src/page.html` — treść i style (polski w HTML, angielski w słowniku `EN` w skrypcie na dole).
- `build.ts` — składa `dist/index.html` (logo integracji z apps/web/src/modules/marketplace/logos, ikony, pszczoła).
- Język: automatycznie z przeglądarki, przełącznik PL/EN, albo `?lang=en`.

## Wdrożenie

Domeny są przypięte w `wrangler.toml` (`routes`, `custom_domain = true`); strefa hive5.run jest w Cloudflare.

## Każde wdrożenie

```bash
npm run landing:deploy      # build + wrangler deploy
```

Wymaga zalogowanego Wranglera (`npx wrangler login`) albo `CLOUDFLARE_API_TOKEN`.
