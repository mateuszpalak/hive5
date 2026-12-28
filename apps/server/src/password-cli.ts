import { randomBytes } from 'node:crypto';
import { text } from 'node:stream/consumers';
import { PASSWORD_MIN_LENGTH } from '@hive/contracts';
import { hashPassword, isPasswordLongEnough } from './core/auth/passwords.ts';
import { loadConfig, loadDotEnv } from './core/config.ts';
import { createDb } from './core/db.ts';
import { Identity } from './core/identity.ts';

const USAGE = `Usage: npm run password:reset -- <e-mail>
       node apps/server/src/password-cli.ts <e-mail>   (in the server container)

Sets a new password for an account, signs it out everywhere
and ends its API and A2A tokens.
The new password is read from standard input (one line). Without input,
a random password is generated and printed once.

  echo 'a new long password' | npm run password:reset -- ada@example.com`;

const GENERATED_PASSWORD_BYTES = 18;

async function readPassword(): Promise<{ password: string; generated: boolean }> {
  if (!process.stdin.isTTY) {
    const piped = (await text(process.stdin)).split(/\r?\n/)[0] ?? '';
    if (piped) return { password: piped, generated: false };
  }
  return { password: randomBytes(GENERATED_PASSWORD_BYTES).toString('base64url'), generated: true };
}

async function main(argv: readonly string[]): Promise<number> {
  const email = argv[0]?.trim();
  if (!email || email === '--help' || email === '-h' || !email.includes('@')) {
    console.error(USAGE);
    return email === '--help' || email === '-h' ? 0 : 1;
  }
  const { password, generated } = await readPassword();
  if (!isPasswordLongEnough(password)) {
    console.error(`The password must have at least ${PASSWORD_MIN_LENGTH} characters.`);
    return 1;
  }
  loadDotEnv();
  const config = loadConfig();
  const db = createDb(config.databaseUrl, { max: 1 });
  try {
    const result = await new Identity(db, config.orgName).resetPassword(email, await hashPassword(password));
    if (!result) {
      console.error(`No active account with the e-mail ${email}.`);
      return 1;
    }
    console.log(`Password set for ${email}; signed out of ${result.revokedSessions} session(s).`);
    if (generated) console.log(`New password: ${password}`);
    return 0;
  } finally {
    await db.end();
  }
}

process.exitCode = await main(process.argv.slice(2));
