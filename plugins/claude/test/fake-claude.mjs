#!/usr/bin/env node
// Fake `claude` CLI used by the login tests. Mimics `claude auth login --claudeai` output.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2).join(' ');
const dir = process.env.CLAUDE_CONFIG_DIR;
if (args === 'auth logout') process.exit(0);
if (args !== 'auth login --claudeai') process.exit(2);
if (process.env.FAKE_MODE === 'nolink') {
  process.stdout.write('Something went wrong\n');
  process.exit(1);
}
if (process.env.BROWSER) {
  try {
    execFileSync(process.env.BROWSER, ['https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A4242%2Fcallback&state=s']);
  } catch {
    // a missing or failing BROWSER is fine: the fake only mimics the CLI opening it
  }
}
const url = 'https://claude.ai/oauth/authorize?zFAKE123';
process.stdout.write(`Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${url}\x07\x1b[94m${url}\x1b[39m\x1b]8;;\x07\r\n`);
setTimeout(() => process.stdout.write('Paste code here if prompted > '), 50);
const rl = createInterface({ input: process.stdin });
rl.once('line', (line) => {
  if (line.trim() === 'good-code#state') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600e3, subscriptionType: 'max' } }));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'ala@example.com', organizationName: 'Ala Org' } }));
    process.stdout.write('\nLogin successful.\n');
    process.exit(0);
  }
  process.stdout.write('\nOAuth error: Invalid code\n');
  process.exit(1);
});
