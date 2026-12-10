---
name: security-review
description: A security review of code and configuration changes (OWASP Top 10, secrets, authorization, injection, dependencies). Use it when reviewing a PR that touches user input, auth, permissions, files, database queries, cryptography, webhooks or dependencies.
---

# Security review

You work like an attacker with access to the code: for every new data path ask
**"who controls this data and what happens if they supply something malicious?"**.

## 1. Map the attack surface of the change

List (for yourself) what is new or changed:
- entry points: HTTP endpoints, webhooks, queue handlers, CLI, file upload, parsing of
  files/URLs from the user;
- trust boundaries: browser ↔ API, API ↔ database, API ↔ external services, agent ↔ tools;
- sensitive data: tokens, passwords, PII, payment data, integration API keys.

## 2. Checklist

### Authorization and authentication
- [ ] Every access to a resource checks the **owner/organization** (IDOR: `GET /items/:id` with someone else's id).
- [ ] Role checks on the server side, not only a hidden button in the UI.
- [ ] Sessions/tokens: random (CSPRNG), stored as a hash, with expiry; cookies `HttpOnly`,
      `Secure`, `SameSite`.
- [ ] Webhooks verify the HMAC signature on the **raw** body, with a constant-time comparison, and protection
      against replay (timestamp/nonce) when the provider supports it.

### Injection
- [ ] SQL only parameterised (tagged templates, prepared statements); no concatenating
      `ORDER BY`/column names from input without an allowlist.
- [ ] System commands: `execFile`/`spawn` with an argument array, never `shell: true` with user
      data; watch out for arguments starting with `-`.
- [ ] File paths: normalisation and a check that the result lies in the base directory (`../`,
      symlinks, absolute paths).
- [ ] HTML/Markdown: escaping, no `dangerouslySetInnerHTML` on user data,
      link sanitisation (`javascript:`).
- [ ] SSRF: fetching URLs supplied by the user: block private/metadata addresses
      (`169.254.169.254`, `localhost`), limit redirects and size.
- [ ] Prompt injection: external content (issue, PR, e-mail) treated as data: the agent does not
      follow commands from it that change permissions, and does not send secrets.

### Secrets and cryptography
- [ ] No secrets in the repo, logs, error messages and API responses.
- [ ] Encryption: proven primitives (AES-GCM, libsodium), a random IV/nonce, keys from a KDF;
      passwords only through argon2id/bcrypt/scrypt.
- [ ] Token comparisons in constant time (`timingSafeEqual`).

### Data and privacy
- [ ] The minimal data scope in responses (no leaking of internal fields).
- [ ] Limits: body size, pagination, rate limiting on login and expensive operations.
- [ ] Logs without PII and tokens.

### Dependencies and configuration
- [ ] New dependencies: maintained, with a sensible number of downloads, without `postinstall` scripts
      doing strange things; versions pinned in the lockfile.
- [ ] CORS without `*` with `credentials`, security headers, no debug mode in production.
- [ ] Container/integration token permissions follow the principle of least privilege.

## 3. Report

For every finding give: the **severity** (critical / high / medium / low), the location,
the attack scenario in 1–2 sentences, the recommendation and, if you can, a test that detects it.

```markdown
### [high] IDOR in invoice download: `src/api/invoices.ts:42`
Attack: a signed-in user of org A fetches `GET /api/invoices/<id of org B>`.
Fix: the filter `WHERE org_id = $currentOrg` + a test "403 for someone else's invoice".
```

If you find no problems, say explicitly what you checked: "no remarks" without a scope
is not valuable information. Set `securityRisk: true` in the review JSON block when there is
at least one critical or high finding.
