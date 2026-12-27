export interface OptionGrammar {
  readonly value: ReadonlySet<string>;
  readonly script: ReadonlySet<string>;
  readonly attachedOnly: ReadonlySet<string>;
  readonly unsure: ReadonlySet<string>;
}

type OptionKind = 'flag' | 'value' | 'script' | 'unsure';

export interface ReadOption {
  name: string;
  kind: OptionKind;
  attached: string | null;
}

export interface OptionScan {
  readonly end: number;
  readonly names: readonly string[];
  readonly scripts: readonly string[];
  readonly unsure: boolean;
}

function nameSet(names = ''): ReadonlySet<string> {
  return new Set(names.split(' ').filter(Boolean));
}

export function optionGrammar(value = '', special: { script?: string; attachedOnly?: string; unsure?: string } = {}): OptionGrammar {
  return { value: nameSet(value), script: nameSet(special.script), attachedOnly: nameSet(special.attachedOnly), unsure: nameSet(special.unsure) };
}

export const NO_OPTIONS = optionGrammar();

const SHORTEST_ABBREVIATION = '--co'.length;

function kindOf(name: string, grammar: OptionGrammar): OptionKind {
  if (grammar.script.has(name)) return 'script';
  if (grammar.value.has(name)) return 'value';
  return grammar.unsure.has(name) ? 'unsure' : 'flag';
}

function readLongOption(word: string, grammar: OptionGrammar): ReadOption {
  const eq = word.indexOf('=');
  const written = eq < 0 ? word : word.slice(0, eq);
  let kind = kindOf(written, grammar);
  let name = written;
  if (kind === 'flag' && written.length >= SHORTEST_ABBREVIATION) {
    const full = [...grammar.script].find((s) => s.startsWith(written));
    if (full) [name, kind] = [full, 'script'];
  }
  return { name, kind, attached: eq < 0 ? null : word.slice(eq + 1) };
}

export function readOption(word: string, grammar: OptionGrammar): ReadOption {
  const exact = kindOf(word, grammar);
  if (exact !== 'flag') return { name: word, kind: exact, attached: null };
  if (word.startsWith('--')) return readLongOption(word, grammar);
  for (let i = 1; i < word.length; i += 1) {
    const name = `-${word[i]!}`;
    if (grammar.attachedOnly.has(name)) break;
    const kind = kindOf(name, grammar);
    if (kind !== 'flag') return { name, kind, attached: word.slice(i + 1).replace(/^=/, '') || null };
  }
  return { name: word, kind: 'flag', attached: null };
}

export const isOption = (word: string): boolean => word.startsWith('-') && word !== '-' && word !== '--';

export const hasBlank = (word: string): boolean => /\s/.test(word);

export function scanOptions(argv: readonly string[], start: number, grammar: OptionGrammar = NO_OPTIONS): OptionScan {
  const names: string[] = [];
  const scripts: string[] = [];
  let unsure = false;
  let i = start;
  while (i < argv.length && isOption(argv[i]!)) {
    const { name, kind, attached } = readOption(argv[i]!, grammar);
    const next = argv[i + 1] ?? '';
    const script = kind === 'script' && (attached !== null || hasBlank(next));
    names.push(name);
    if (script) scripts.push(attached ?? next);
    unsure = kind === 'unsure' && attached === null;
    i += attached === null && (kind === 'value' || script) ? 2 : 1;
  }
  if (argv[i] === '--') return { end: i + 1, names, scripts, unsure: false };
  return { end: i, names, scripts, unsure };
}

export function inlineScripts(argv: readonly string[], grammar: OptionGrammar): string[] {
  const scripts: string[] = [];
  argv.forEach((word, i) => {
    if (i === 0 || !isOption(word)) return;
    const { kind, attached } = readOption(word, grammar);
    if (kind === 'script') scripts.push(attached ?? argv[i + 1] ?? '');
  });
  return scripts;
}
