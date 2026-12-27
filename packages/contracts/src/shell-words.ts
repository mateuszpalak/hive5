export const GIT_VALUE_OPTS: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path']);

export const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

export function baseName(program: string): string {
  return (program.split('/').at(-1) ?? program).toLowerCase().replace(/\.exe$/, '');
}

function quoteWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

export function quoteWords(words: readonly string[]): string {
  return words.map(quoteWord).join(' ');
}
