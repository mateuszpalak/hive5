#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  DEFAULT_SCRIPT_DECISION_TIMEOUT_SECONDS,
  MAX_DECISION_POLL_SECONDS,
  MAX_DECISION_TIMEOUT_SECONDS,
  MIN_DECISION_TIMEOUT_SECONDS,
  decisionOutcome,
  decisionSchema,
  parseDurationSeconds,
  type CreateDecisionBody,
  type Decision,
  type DecisionOutcome,
} from '@hive/contracts';

/**
 * PLQ-432 — `hive ask`: ask a person a question from a script or CI and (with `--wait`) block until
 * they answer. Talks to `/api/chat/decisions` with a decision token (Ustawienia → Tokeny API →
 * Tokeny decyzji), read from HIVE_TOKEN — never from argv, where other users could see it.
 *
 *   HIVE_URL=https://hive.example HIVE_TOKEN=hive_dec_… hive ask "Puścić migrację na prod?" --wait
 *
 * Exit codes: 0 answered (or asked, without --wait), 2 timed out, 1 error / withdrawn.
 */

export const EXIT = { answered: 0, timedOut: 2, error: 1 } as const satisfies Record<string, number>;

const USAGE = `Użycie: hive ask "Pytanie?" [opcje]

  --option <tekst>       odpowiedź do wyboru (powtarzalne, 2–6; bez opcji: Tak / Nie)
  --recommended <tekst>  zaznacz opcję jako polecaną
  --free-text            pozwól odpowiedzieć własnymi słowami
  --to <@osoba>          kto odpowiada (@uchwyt, e-mail, imię); domyślnie każdy na kanale
  --channel <#kanał>     gdzie zapytać (domyślnie kanał tokenu; bez kanału: rozmowa z --to)
  --context <tekst|@plik> kontekst w markdown pod pytaniem
  --timeout <czas>       jak długo czekać: 30s, 10m, 2h, 1d (domyślnie 1h)
  --wait                 czekaj na odpowiedź i wypisz ją
  --key <klucz>          klucz idempotencji: ponowne uruchomienie zwraca tę samą prośbę
  --json                 wynik jako JSON

Środowisko: HIVE_URL (adres serwera Hive5), HIVE_TOKEN (token decyzji hive_dec_…).
Kody wyjścia: 0 odpowiedź, 2 minął czas, 1 błąd.`;

export interface CliIo {
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  out: (text: string) => void;
  err: (text: string) => void;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

class CliError extends Error {}

const responseSchema = z.object({ decision: decisionSchema });
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 500;
const REQUEST_TIMEOUT_MS = (MAX_DECISION_POLL_SECONDS + 15) * 1000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run `hive <args>`; returns the exit code. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    const [command, ...rest] = argv;
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      io.out(USAGE);
      return command ? EXIT.answered : EXIT.error;
    }
    if (command !== 'ask') throw new CliError(`Nieznane polecenie „${command}”.\n\n${USAGE}`);
    return await ask(rest, io);
  } catch (err) {
    io.err(err instanceof CliError ? err.message : `Błąd: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.error;
  }
}

async function ask(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: {
      option: { type: 'string', multiple: true },
      recommended: { type: 'string', multiple: true },
      'free-text': { type: 'boolean' },
      to: { type: 'string' },
      channel: { type: 'string' },
      context: { type: 'string' },
      timeout: { type: 'string' },
      wait: { type: 'boolean' },
      key: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    io.out(USAGE);
    return EXIT.answered;
  }
  const question = positionals.join(' ').trim();
  if (!question) throw new CliError(`Podaj pytanie.\n\n${USAGE}`);
  const base = (io.env['HIVE_URL'] ?? '').replace(/\/+$/, '');
  const token = io.env['HIVE_TOKEN'] ?? '';
  if (!base) throw new CliError('Ustaw HIVE_URL — adres serwera Hive5, np. https://hive.example.com');
  if (!/^https?:\/\//.test(base)) throw new CliError('HIVE_URL musi zaczynać się od http:// albo https://');
  if (!token) throw new CliError('Ustaw HIVE_TOKEN — token decyzji (Ustawienia → Tokeny API → Tokeny decyzji)');

  const timeoutSeconds = values.timeout ? parseDurationSeconds(values.timeout) : DEFAULT_SCRIPT_DECISION_TIMEOUT_SECONDS;
  if (timeoutSeconds === null || timeoutSeconds < MIN_DECISION_TIMEOUT_SECONDS || timeoutSeconds > MAX_DECISION_TIMEOUT_SECONDS) {
    throw new CliError('--timeout: podaj czas od 10s do 7d, np. 30s, 10m, 2h, 1d');
  }
  const recommended = new Set((values.recommended ?? []).map((r) => r.trim().toLowerCase()));
  const options = (values.option ?? []).map((label) => ({ label: label.trim(), ...(recommended.has(label.trim().toLowerCase()) ? { recommended: true } : {}) }));
  const context = values.context?.startsWith('@') ? await readFile(values.context.slice(1), 'utf8') : values.context;

  const body: CreateDecisionBody = {
    question,
    options,
    allowFreeText: values['free-text'] === true,
    timeoutSeconds,
    // one key per invocation: a retried POST never asks twice
    key: values.key ?? randomUUID(),
    ...(values.to ? { to: values.to } : {}),
    ...(values.channel ? { channel: values.channel } : {}),
    ...(context ? { context } : {}),
  };
  const client = new DecisionClient(base, token, io);
  let decision = await client.create(body);
  if (values.wait) {
    if (!values.json) io.err(`Czekam na odpowiedź${decision.addressedTo ? ` od: ${decision.addressedTo.name}` : ''}… (${link(base, decision)})`);
    decision = await client.waitFor(decision);
  }
  return report(decisionOutcome(decision), values.json === true, base, decision, io);
}

function link(base: string, d: Decision): string {
  return d.link ? `${base}${d.link}` : d.id;
}

function report(outcome: DecisionOutcome, json: boolean, base: string, decision: Decision, io: CliIo): number {
  if (json) io.out(JSON.stringify(outcome));
  switch (outcome.status) {
    case 'answered':
      if (!json) {
        io.out([outcome.choice, outcome.text].filter(Boolean).join(': '));
        io.err(`Odpowiedź od: ${outcome.answered_by.name}`);
      }
      return EXIT.answered;
    case 'pending':
      if (!json) io.out(`${decision.id}\t${link(base, decision)}`);
      return EXIT.answered;
    case 'timed_out':
      if (!json) io.err('Minął czas na odpowiedź.');
      return EXIT.timedOut;
    case 'cancelled':
      if (!json) io.err('Pytanie zostało wycofane.');
      return EXIT.error;
  }
}

class DecisionClient {
  readonly #base: string;
  readonly #token: string;
  readonly #io: CliIo;

  constructor(base: string, token: string, io: CliIo) {
    this.#base = base;
    this.#token = token;
    this.#io = io;
  }

  create(body: CreateDecisionBody): Promise<Decision> {
    return this.#request('POST', '/api/chat/decisions', body);
  }

  /** Long-poll until the decision is not pending (the server answers at the latest at its expiry). */
  async waitFor(decision: Decision): Promise<Decision> {
    let current = decision;
    while (current.status === 'pending') {
      if (this.#io.signal?.aborted) throw new CliError('Przerwano.');
      current = await this.#request('GET', `/api/chat/decisions/${encodeURIComponent(current.id)}?wait=${MAX_DECISION_POLL_SECONDS}`);
    }
    return current;
  }

  /** One API call; network errors and 5xx / 429 are retried with backoff (POST is idempotent by its key). */
  async #request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Decision> {
    const sleep = this.#io.sleep ?? defaultSleep;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.#io.fetch(`${this.#base}${path}`, {
          method,
          headers: { authorization: `Bearer ${this.#token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: this.#io.signal ? AbortSignal.any([this.#io.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        if (this.#io.signal?.aborted) throw new CliError('Przerwano.');
        if (attempt >= MAX_ATTEMPTS) throw new CliError(`Nie udało się połączyć z ${this.#base}: ${err instanceof Error ? err.message : String(err)}`);
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      const payload: unknown = await res.json().catch(() => null);
      if (res.ok) {
        const parsed = responseSchema.safeParse(payload);
        if (!parsed.success) throw new CliError('Serwer zwrócił nieoczekiwaną odpowiedź — czy HIVE_URL wskazuje serwer Hive5?');
        return parsed.data.decision;
      }
      if ((res.status >= 500 || res.status === 429) && attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
        continue;
      }
      const message = errorSchema.safeParse(payload);
      throw new CliError(`Błąd ${res.status}: ${message.success ? message.data.error.message : res.statusText}`);
    }
  }
}

if (import.meta.main) {
  const abort = new AbortController();
  process.once('SIGINT', () => abort.abort());
  process.once('SIGTERM', () => abort.abort());
  const code = await runCli(process.argv.slice(2), {
    env: process.env,
    fetch,
    out: (t) => process.stdout.write(`${t}\n`),
    err: (t) => process.stderr.write(`${t}\n`),
    signal: abort.signal,
  });
  process.exitCode = code;
}
