function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function authPage(title: string, message: string, opts: { redirect?: string } = {}): string {
  const redirect = opts.redirect ? escapeHtml(opts.redirect) : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Hive5</title>
<style>
:root{color-scheme:light dark;--bg:#f8fafc;--fg:#0f172a;--muted:#64748b;--card:#fff;--accent:#f59e0b}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f17;--fg:#e2e8f0;--muted:#94a3b8;--card:#131a26}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;padding:16px}
.card{max-width:420px;width:100%;background:var(--card);border-radius:16px;padding:32px;box-shadow:0 10px 30px rgba(0,0,0,.12);text-align:center}
h1{font-size:1.25rem;margin:0 0 8px} p{color:var(--muted);margin:0 0 16px}
a.btn{display:inline-block;background:var(--accent);color:#1a1200;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600}
.logo{font-size:2rem;margin-bottom:8px}
</style>${redirect ? `<meta http-equiv="refresh" content="0;url=${redirect}">` : ''}</head>
<body><main class="card"><div class="logo">🐝</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
${redirect ? `<a class="btn" href="${redirect}">Open the Hive5 app</a>` : '<a class="btn" href="/">Back to Hive5</a>'}</main></body></html>`;
}
