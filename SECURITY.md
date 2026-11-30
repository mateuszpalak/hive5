# Security Policy

Hive5 runs AI agents with access to code, chat history, credentials of connected services and
terminals on people's devices. We take reports about it seriously.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests,
discussions or chat channels.**

Use GitHub's private vulnerability reporting instead:

**[Report a vulnerability privately](https://github.com/mateuszpalak/hive5/security/advisories/new)**

The form opens a private security advisory that only you and the maintainers can see. We use it for
the details, follow-up questions and the coordinated fix. Please include:

- a description of the issue and its impact (what an attacker can read, change or run);
- the affected component (server module, web UI, desktop app, Hive5 Core, runner, plugin) and the
  version or commit;
- steps to reproduce or a proof of concept;
- any mitigation you know of.

## What to expect

- We acknowledge a report within **5 working days**.
- We aim to confirm the issue and share a plan with a timeline within **14 days**.
- We keep you informed in the advisory until the fix is released, and we credit you in the advisory
  and the release notes unless you prefer to stay anonymous.

Hive5 is a small project maintained by a small team, so please allow reasonable time for a fix
before any public disclosure. We will agree a disclosure date with you in the advisory.

## Scope

In scope, for example:

- authentication and authorization (organization roles, DM privacy, admins seeing content they
  should not);
- an agent escaping its workspace sandbox or reaching server secrets;
- an agent approval, a webhook or another untrusted input acting with a person's authority;
- SSRF through user-supplied URLs (A2A, integrations);
- the desktop app exposing native capabilities to web content;
- the Hive5 Core daemon or the device runner accepting commands from someone other than its owner.

Out of scope:

- issues that need a compromised device or an already compromised administrator account;
- self-hosted deployments that ignore the documented requirements (for example a public server with
  `ALLOW_DEV_LOGIN=1`);
- denial of service by volume, spam and social engineering;
- reports from automated scanners without a demonstrated impact.

## Testing rules

- Test only against your own installation. Do not access, change or delete data that is not yours.
- Do not run denial of service tests or disrupt services used by others.
- Never use real personal data, tokens or credentials in a report.

## Supported versions

Hive5 is pre-1.0. Security fixes go to the `main` branch and the latest release only.
