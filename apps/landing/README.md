# Hive5 — landing page

Statyczna strona produktu (PL/EN) z listą oczekujących, hostowana na Cloudflare Pages.

- `src/page.html` — treść i style (polski w HTML, angielski w słowniku `EN` w skrypcie na dole).
- `build.ts` — składa `dist/index.html` (logo integracji z apps/web/src/modules/marketplace/logos, ikony, pszczoła).
- `functions/api/waitlist.ts` — `POST /api/waitlist`, zapis e-maili do Cloudflare KV (`WAITLIST`).
- Język: automatycznie z przeglądarki, przełącznik PL/EN, albo `?lang=en`.

## Wdrożenie (jednorazowo)

```bash
npx wrangler login                                  # logowanie do Cloudflare w przeglądarce
cd apps/landing
npx wrangler kv namespace create WAITLIST           # wklej zwrócone id do wrangler.toml
npx wrangler pages project create hive5-landing --production-branch main
```

## Każde wdrożenie

```bash
npm run landing:deploy      # build + wrangler pages deploy
```

Lista zapisanych: `cd apps/landing && npx wrangler kv key list --binding WAITLIST --remote`.
Własna domena: Cloudflare → Workers & Pages → hive5-landing → Custom domains.
