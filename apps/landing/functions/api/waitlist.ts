/**
 * Cloudflare Pages Function: POST /api/waitlist {email, lang, company?}
 * Stores one KV entry per email (binding WAITLIST). `company` is a honeypot: bots fill it, people never see it.
 * List entries: npx wrangler kv key list --binding WAITLIST (from apps/landing).
 */
interface Env {
  WAITLIST: KVNamespace;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let body: { email?: unknown; lang?: unknown; company?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (typeof body.company === 'string' && body.company.trim() !== '') return json({ ok: true }); // bot: pretend success
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) return json({ error: 'invalid_email' }, 400);
  const lang = body.lang === 'en' ? 'en' : 'pl';
  const key = `email:${email}`;
  if (!(await env.WAITLIST.get(key))) {
    await env.WAITLIST.put(key, JSON.stringify({ email, lang, at: new Date().toISOString(), country: request.headers.get('cf-ipcountry') ?? null }));
  }
  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = async () => json({ error: 'method_not_allowed' }, 405);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
