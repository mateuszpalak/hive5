import { hasBlank, inlineScripts, isOption, NO_OPTIONS, optionGrammar, readOption, scanOptions, type OptionGrammar } from './shell-options.ts';
import { ASSIGNMENT, baseName, GIT_VALUE_OPTS, quoteWords } from './shell-words.ts';

export interface WrapperStep {
  argv: readonly string[];
  dynamic: boolean;
  done: boolean;
}

interface WrapperCall {
  argv: readonly string[];
  dynamic: boolean;
  env: Record<string, string>;
  gitAliases: Map<string, string>;
  literalWords: (src: string) => string[];
  runNested: (src: string) => void;
  keepWrapper: (argv: readonly string[]) => void;
}

type WrapperHandler = (call: WrapperCall) => WrapperStep;

interface Runner {
  readonly options: OptionGrammar;
  readonly subcommands: ReadonlySet<string>;
  readonly commandOptions: OptionGrammar;
  readonly wordsBefore: ReadonlyMap<string, number>;
  readonly commandMarkers: ReadonlySet<string>;
  readonly keptSubcommands: ReadonlySet<string>;
}

export const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'csh', 'tcsh', 'busybox']);
const SHELL_WORD_OPTIONS = new Set(['--rcfile', '--init-file']);
const COMMAND_QUERY = /^-p*v[pv]*$/i;
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

const SUDO = optionGrammar('-u -g -h -p -C -D -R -r -t -T -U --user --group --host --prompt --chdir --chroot --role --type --close-from --other-user --command-timeout');
const ENV = optionGrammar('-u --unset -C --chdir -P -a --argv0', { script: '-S --split-string' });
const NICE = optionGrammar('-n --adjustment');
const IONICE = optionGrammar('-c -n -p -P -u --class --classdata --pid');
const STDBUF = optionGrammar('-i -o -e --input --output --error');
const TIME = optionGrammar('-f -o --format --output');
const TIMEOUT = optionGrammar('-s -k --signal --kill-after');
const CAFFEINATE = optionGrammar('-t -w');
const EXEC = optionGrammar('-a');
const CHROOT = optionGrammar('-u -g -G --userspec --groups');
const WATCH = optionGrammar('-n --interval -q --equexit');
const XARGS = optionGrammar('-I -n -P -L -s -d -E -a -J -R -S --max-args --max-procs --delimiter --arg-file --max-chars --process-slot-var', {
  attachedOnly: '-i -e -l',
  unsure: '--replace --eof --max-lines',
});
const PARALLEL = optionGrammar(
  [
    '-j -P -S -a -n -N -L -s -d -C -I -E -J --jobs --max-procs --sshlogin --sshloginfile --slf --arg-file --max-args --max-replace-args --max-chars',
    '--delimiter --colsep --delay --timeout --joblog --results --retries --tmpdir --tempdir --workdir --wd --tagstring --halt --load --memfree --nice',
    '--block --recstart --recend --env --basefile --bf --return --trc --arg-sep --arg-file-sep --profile --rpl --limit',
  ].join(' '),
  { attachedOnly: '-i -l' },
);
const FLOCK = optionGrammar('-w -E --timeout --wait --conflict-exit-code', { script: '-c --command' });
const SCRIPT = optionGrammar('-E -I -O -B -T -m -o --echo --log-in --log-out --log-io --log-timing --logging-format --output-limit', {
  script: '-c --command',
  attachedOnly: '-t',
});
const SU = optionGrammar('-u -g -G -s -w --user --group --supp-group --shell --whitelist-environment', { script: '-c --command --session-command' });
const NIX_SHELL = optionGrammar('-p -A -I --attr --packages', { script: '--run --command' });
const SSH = optionGrammar('-p -i -l -o -F -J -L -R -D -W -b -c -E -e -m -O -Q -S -w -B -I');
const NPX_VALUES = '-p --package --registry --cache --userconfig';
const NPX = optionGrammar(`${NPX_VALUES} -w --workspace --prefix --loglevel --script-shell`, { script: '-c --call' });
const DOTENV_VALUE = new Set(['-e', '-c', '-v', '-p']);

const STRACE = optionGrammar(
  [
    '-e -o -O -p -P -s -S -u -E -a -b -I -U -X --attach --output --trace --trace-path --string-limit --user --env --columns --summary-sort-by',
    '--summary-overhead --summary-columns --interruptible --detach-on --status --signal --abbrev --verbose --raw --read --write --inject --fault --argv0',
  ].join(' '),
);
const LTRACE = optionGrammar('-a -A -D -e -F -l -n -o -p -s -u -w -x -X --align --config --debug --indent --library --output --where');
const TRUSS = optionGrammar('-o -s -p -b -n -t');
const LLDB = optionGrammar('-a -k -K -o -O -s -S -p -n -f --arch --one-line --one-line-before-file --source --source-before-file --attach-pid --attach-name --file');

const CONTAINER = optionGrammar(
  [
    '-c -H -l --context --host --log-level --config --tlscacert --tlscert --tlskey --connection --url --identity --root --runroot --storage-driver',
    '--storage-opt --cgroup-manager --events-backend --hooks-dir --module --runtime --tmpdir --namespace --address',
  ].join(' '),
);
const COMPOSE = optionGrammar('-f -p --file --project-name --profile --env-file --project-directory --ansi --parallel --progress --workdir');
const CONTAINER_EXEC = optionGrammar('-e --env -u --user -w --workdir --env-file --detach-keys --index');
const CONTAINER_TOOLS = ['docker', 'podman', 'nerdctl'];
const COMPOSE_TOOLS = new Set(['docker-compose', 'podman-compose']);

function runner(subcommands: string, globalValues = '', commandValues = '', special: { script?: string; wordsBefore?: [string, number][]; commandMarkers?: string[]; kept?: string[] } = {}): Runner {
  return {
    options: optionGrammar(globalValues),
    subcommands: new Set(subcommands.split(' ')),
    commandOptions: optionGrammar(`${NPX_VALUES} ${globalValues} ${commandValues}`, special.script ? { script: special.script } : {}),
    wordsBefore: new Map(special.wordsBefore),
    commandMarkers: new Set(special.commandMarkers),
    keptSubcommands: new Set(special.kept),
  };
}

const RUNNERS: ReadonlyMap<string, Runner> = new Map([
  ['bundle', runner('exec', '', '--gemfile')],
  ['poetry', runner('run', '-C -P --directory --project')],
  ['pipenv', runner('run', '--python --pypi-mirror')],
  ['pdm', runner('run', '--config --project')],
  ['rye', runner('run', '', '--pyproject')],
  [
    'uv',
    runner(
      'run',
      '--directory --project --config-file --cache-dir --color --python-preference --allow-insecure-host',
      [
        '-w -i -f -C -P --with --with-editable --with-requirements --python --extra --no-extra --group --no-group --only-group --env-file --index',
        '--default-index --index-url --extra-index-url --find-links --index-strategy --keyring-provider --resolution --prerelease --fork-strategy',
        '--exclude-newer --link-mode --config-setting --refresh-package --reinstall-package --upgrade-package --no-build-package --no-binary-package',
      ].join(' '),
    ),
  ],
  ['hatch', runner('run', '-e -p --env --project --data-dir --cache-dir --config')],
  ['npm', runner('exec x', '-C -w --prefix --workspace --registry --cache --userconfig --globalconfig --loglevel --script-shell', '', { script: '-c --call' })],
  ['pnpm', runner('exec dlx', '-C -F --dir --filter --filter-prod --reporter --loglevel --store-dir --workspace-concurrency --resume-from')],
  ['yarn', runner('exec dlx', '--cwd --modules-folder --cache-folder --registry --use-yarnrc --mutex', '', { wordsBefore: [['workspace', 1]] })],
  ['bun', runner('x exec', '--cwd --env-file --filter', '', { kept: ['exec'] })],
  ['mise', runner('exec x', '-C -E -j --cd --env --jobs', '', { script: '-c --command', commandMarkers: ['--'] })],
  ['asdf', runner('exec')],
  ['devbox', runner('run', '', '-e --config --env --env-file')],
  ['nix', runner('run shell develop', '--experimental-features --extra-experimental-features', '', { commandMarkers: ['-c', '--command'], kept: ['develop'] })],
  [
    'perf',
    runner('stat record trace', '', '-e -o -t -C -r -F -c -I -x -D -G -m -u --event --output --pid --tid --cpu --repeat --freq --count --field-separator --delay --cgroup', {
      kept: ['stat', 'record', 'trace'],
    }),
  ],
]);

function shellScriptOf(argv: readonly string[]): { inline: string | null; readsStdin: boolean } {
  let i = baseName(argv[0]!) === 'busybox' ? 2 : 1;
  let inline = false;
  let attached: string | null = null;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === '--' || a === '-') {
      i += 1;
      break;
    }
    if (!/^[-+]/.test(a)) break;
    if (a.startsWith('--command=')) attached = a.slice('--command='.length);
    const letters = /^[-+][A-Za-z]+$/.test(a) ? a.slice(1) : '';
    if (a === '--command' || (a.startsWith('-') && letters.includes('c'))) inline = true;
    i += 1 + (SHELL_WORD_OPTIONS.has(a) ? 1 : letters.replace(/[^oO]/g, '').length);
  }
  if (inline) return { inline: argv[i] ?? '', readsStdin: false };
  return { inline: attached, readsStdin: attached === null && i >= argv.length };
}

export function readsScriptFromStdin(argv: readonly string[]): boolean {
  const program = baseName(argv[0]!);
  if (program === 'parallel') return argv.length === 1;
  return SHELLS.has(program) && shellScriptOf(argv).readsStdin;
}

function continueWith(argv: readonly string[]): WrapperStep {
  return { argv, dynamic: false, done: false };
}

function finishWith(argv: readonly string[]): WrapperStep {
  return { argv, dynamic: false, done: true };
}

function keepCommand({ argv, dynamic }: WrapperCall): WrapperStep {
  return { argv, dynamic, done: true };
}

function runWords({ runNested }: WrapperCall, words: readonly string[]): void {
  if (words.length) runNested(quoteWords(words));
}

function skipping(grammar: OptionGrammar = NO_OPTIONS, positionals = 0): WrapperHandler {
  return ({ argv }) => continueWith(argv.slice(scanOptions(argv, 1, grammar).end + positionals));
}

function alsoKept(handler: WrapperHandler): WrapperHandler {
  return (call) => {
    const step = handler(call);
    if (step.done || !step.argv.length) return keepCommand(call);
    call.keepWrapper(call.argv);
    return step;
  };
}

function takeAssignments({ argv, env }: WrapperCall, start: number): number {
  let i = start;
  while (i < argv.length && ASSIGNMENT.test(argv[i]!)) {
    const a = argv[i]!;
    const eq = a.indexOf('=');
    env[a.slice(0, eq).replace(/\+$/, '')] = a.slice(eq + 1);
    i += 1;
  }
  return i;
}

function unwrapSudo(call: WrapperCall): WrapperStep {
  return continueWith(call.argv.slice(takeAssignments(call, scanOptions(call.argv, 1, SUDO).end)));
}

function unwrapEnv(call: WrapperCall): WrapperStep {
  const { argv, literalWords } = call;
  let i = 1;
  while (i < argv.length) {
    const a = argv[i]!;
    if (ASSIGNMENT.test(a)) {
      i = takeAssignments(call, i);
      continue;
    }
    if (a === '--') i += 1;
    if (a === '--' || !a.startsWith('-')) break;
    const { kind, attached } = readOption(a, ENV);
    const after = i + (attached === null && kind !== 'flag' ? 2 : 1);
    if (kind === 'script') return continueWith([argv[0]!, ...literalWords(attached ?? argv[i + 1] ?? ''), ...argv.slice(after)]);
    i = after;
  }
  return continueWith(argv.slice(takeAssignments(call, i)));
}

function unwrapCommand({ argv }: WrapperCall): WrapperStep {
  const { end } = scanOptions(argv, 1);
  if (argv.slice(1, end).some((a) => COMMAND_QUERY.test(a))) return finishWith([]);
  return continueWith(argv.slice(end));
}

function unwrapXargs(call: WrapperCall): WrapperStep {
  const { argv } = call;
  const { end, unsure } = scanOptions(argv, 1, XARGS);
  if (end >= argv.length) return finishWith(['echo']);
  if (unsure) runWords(call, [argv[0]!, ...argv.slice(end + 1)]);
  return continueWith(argv.slice(end));
}

const isArgumentSource = (word: string): boolean => /^:::?:?\+?$/.test(word) && word.length > 2;

function unwrapParallel({ argv, runNested }: WrapperCall): WrapperStep {
  const words = argv.slice(scanOptions(argv, 1, PARALLEL).end);
  const source = words.findIndex(isArgumentSource);
  const command = source < 0 ? words : words.slice(0, source);
  if (command.length && !(command.length === 1 && command[0] === '{}')) {
    if (!hasBlank(command[0]!)) return continueWith(command);
    runNested(command.join('\n'));
    return finishWith([]);
  }
  if (source < 0) return finishWith(argv.slice(0, 1));
  const values = words.slice(source).filter((word) => !isArgumentSource(word));
  runNested(values.join('\n'));
  if (words.slice(source + 1).some(isArgumentSource)) runNested(values.join(' '));
  return finishWith([]);
}

function unwrapFlock({ argv, runNested }: WrapperCall): WrapperStep {
  const options = scanOptions(argv, 1, FLOCK);
  options.scripts.forEach(runNested);
  const command = argv.slice(options.end + 1);
  const afterLock = isOption(command[0] ?? '') ? readOption(command[0]!, FLOCK) : null;
  if (afterLock?.kind !== 'script') return continueWith(command);
  runNested(afterLock.attached ?? command[1] ?? '');
  return finishWith([]);
}

function unwrapWatch({ argv, runNested }: WrapperCall): WrapperStep {
  runNested(argv.slice(scanOptions(argv, 1, WATCH).end).join(' '));
  return finishWith([]);
}

function inspectScripts(grammar: OptionGrammar): WrapperHandler {
  return (call) => {
    inlineScripts(call.argv, grammar).forEach(call.runNested);
    return keepCommand(call);
  };
}

function inspectScript(call: WrapperCall): WrapperStep {
  const { argv } = call;
  const logFile = scanOptions(argv, 1, SCRIPT).end;
  if (!inlineScripts(argv, SCRIPT).length) runWords(call, argv.slice(scanOptions(argv, logFile + 1).end));
  return inspectScripts(SCRIPT)(call);
}

function unwrapRunuser(call: WrapperCall): WrapperStep {
  const { argv, runNested } = call;
  const { end, names } = scanOptions(argv, 1, SU);
  if (!names.includes('-u') && !names.includes('--user')) inlineScripts(argv, SU).forEach(runNested);
  return continueWith(argv.slice(end));
}

function unwrapNpx({ argv, runNested }: WrapperCall): WrapperStep {
  inlineScripts(argv, NPX).forEach(runNested);
  return continueWith(argv.slice(scanOptions(argv, 1, NPX).end));
}

function unwrapDotenv({ argv, env }: WrapperCall): WrapperStep {
  const files: string[] = [];
  let i = 1;
  while (i < argv.length && argv[i] !== '--' && argv[i]!.startsWith('-')) {
    if (argv[i] === '-e' || argv[i] === '-c') files.push(argv[i + 1] ?? '');
    i += DOTENV_VALUE.has(argv[i]!) ? 2 : 1;
  }
  if (argv[i] === '--') i += 1;
  if (files.length) env['DOTENV_FILES'] = files.join(',');
  return continueWith(argv.slice(i));
}

function inspectEval(call: WrapperCall): WrapperStep {
  call.runNested(call.argv.slice(call.argv[1] === '--' ? 2 : 1).join(' '));
  return keepCommand(call);
}

function inspectSsh(call: WrapperCall): WrapperStep {
  const host = scanOptions(call.argv, 1, SSH).end;
  const remote = call.argv.slice(scanOptions(call.argv, host + 1, SSH).end);
  if (remote.length) call.runNested(remote.join(' '));
  return keepCommand(call);
}

function inspectKubectl(call: WrapperCall): WrapperStep {
  const separator = call.argv.indexOf('--');
  if (call.argv.includes('exec') && separator > 0) runWords(call, call.argv.slice(separator + 1));
  return keepCommand(call);
}

function inspectContainerTool(call: WrapperCall): WrapperStep {
  const { argv } = call;
  const isCompose = COMPOSE_TOOLS.has(baseName(argv[0]!));
  let i = scanOptions(argv, 1, isCompose ? COMPOSE : CONTAINER).end;
  if (!isCompose && argv[i] === 'container') i += 1;
  else if (!isCompose && argv[i] === 'compose') i = scanOptions(argv, i + 1, COMPOSE).end;
  if (argv[i] === 'exec') runWords(call, argv.slice(scanOptions(argv, i + 1, CONTAINER_EXEC).end + 1));
  return keepCommand(call);
}

function inspectFind(call: WrapperCall): WrapperStep {
  const { argv } = call;
  for (let i = 1; i < argv.length; i += 1) {
    if (!FIND_EXEC.has(argv[i]!)) continue;
    let end = i + 1;
    while (end < argv.length && argv[end] !== ';' && argv[end] !== '+') end += 1;
    runWords(call, argv.slice(i + 1, end));
    i = end;
  }
  if (argv.includes('-delete')) {
    const firstTest = argv.findIndex((a, i) => i > 0 && /^[-(!]/.test(a));
    const roots = argv.slice(1, firstTest);
    runWords(call, ['rm', '-r', ...(roots.length ? roots : ['.'])]);
  }
  return keepCommand(call);
}

function unwrapMulticall({ argv }: WrapperCall): WrapperStep {
  return continueWith(argv.slice(1));
}

function unwrapBusybox(call: WrapperCall): WrapperStep {
  const asShell = inspectShell(call);
  return SHELLS.has(baseName(call.argv[1] ?? '')) ? asShell : unwrapMulticall(call);
}

function unwrapDebuggerArgs(call: WrapperCall): WrapperStep {
  const marker = call.argv.findIndex((a) => a === '--args' || a === '-args');
  return marker < 0 ? keepCommand(call) : continueWith(call.argv.slice(marker + 1));
}

function inspectShell(call: WrapperCall): WrapperStep {
  const { inline } = shellScriptOf(call.argv);
  if (inline !== null) call.runNested(inline);
  return keepCommand(call);
}

function expandGitAlias({ argv, gitAliases, literalWords, runNested }: WrapperCall): readonly string[] {
  const local = new Map(gitAliases);
  let i = 1;
  while (i < argv.length) {
    const a = argv[i]!;
    if (GIT_VALUE_OPTS.has(a)) {
      const v = argv[i + 1] ?? '';
      const m = a === '-c' ? /^alias\.([^=]+)=(.*)$/is.exec(v) : null;
      if (m) local.set(m[1]!.toLowerCase(), m[2]!);
      i += 2;
      continue;
    }
    if (a.startsWith('-')) {
      i += 1;
      continue;
    }
    break;
  }
  const sub = argv[i];
  if (sub === 'config') {
    const args = argv.slice(i + 1).filter((x) => !x.startsWith('--'));
    const m = /^alias\.(.+)$/i.exec(args[0] ?? '');
    if (m && args[1] !== undefined) gitAliases.set(m[1]!.toLowerCase(), args.slice(1).join(' '));
    return argv;
  }
  const alias = sub ? local.get(sub.toLowerCase()) : undefined;
  if (alias === undefined) return argv;
  if (alias.startsWith('!')) {
    runNested(`${alias.slice(1)} ${quoteWords(argv.slice(i + 1))}`);
    return argv;
  }
  const words = literalWords(alias);
  if (words.length && words[0]!.toLowerCase() === sub!.toLowerCase()) return argv;
  const head = argv.slice(0, i).filter((x, k, all) => !(x === '-c' && /^alias\./i.test(all[k + 1] ?? '')) && !(k > 0 && all[k - 1] === '-c' && /^alias\./i.test(x)));
  return [...head, ...words, ...argv.slice(i + 1)];
}

function unwrapGit(call: WrapperCall): WrapperStep {
  const expanded = expandGitAlias(call);
  return { argv: expanded, dynamic: call.dynamic, done: expanded === call.argv };
}

function runnerSubcommandAt(argv: readonly string[], { options, wordsBefore }: Runner): number {
  let at = scanOptions(argv, 1, options).end;
  for (let skipped = wordsBefore.get(argv[at] ?? ''); skipped !== undefined; skipped = wordsBefore.get(argv[at] ?? '')) at += 1 + skipped;
  return at;
}

function unwrapRunner(runner: Runner): WrapperHandler {
  return (call) => {
    const { argv, runNested } = call;
    const at = runnerSubcommandAt(argv, runner);
    const subcommand = argv[at] ?? '';
    if (!runner.subcommands.has(subcommand)) return keepCommand(call);
    if (at > 1 || runner.keptSubcommands.has(subcommand)) call.keepWrapper(argv);
    const { end, scripts } = scanOptions(argv, at + 1, runner.commandOptions);
    const command = argv.slice(end);
    const marker = command.findIndex((word) => runner.commandMarkers.has(word));
    const toolWords = runner.commandMarkers.size && argv[end - 1] !== '--' ? command.slice(0, marker < 0 ? undefined : marker) : [];
    [...scripts, ...inlineScripts(toolWords, runner.commandOptions)].forEach(runNested);
    if (marker >= 0) runWords(call, command.slice(marker + 1));
    if (command.length !== 1 || !hasBlank(command[0]!)) return continueWith(command);
    runNested(command[0]!);
    return finishWith([]);
  };
}

const WRAPPERS: ReadonlyMap<string, WrapperHandler> = new Map([
  ...[...SHELLS].map((name): [string, WrapperHandler] => [name, inspectShell]),
  ...[...RUNNERS].map(([name, spec]): [string, WrapperHandler] => [name, unwrapRunner(spec)]),
  ...[...CONTAINER_TOOLS, ...COMPOSE_TOOLS].map((name): [string, WrapperHandler] => [name, inspectContainerTool]),
  ['nohup', skipping()],
  ['setsid', skipping()],
  ['chronic', skipping()],
  ['unbuffer', skipping()],
  ['builtin', skipping()],
  ['time', skipping(TIME)],
  ['nocorrect', skipping()],
  ['noglob', skipping()],
  ['nice', skipping(NICE)],
  ['ionice', skipping(IONICE)],
  ['stdbuf', skipping(STDBUF)],
  ['caffeinate', skipping(CAFFEINATE)],
  ['exec', skipping(EXEC)],
  ['runuser', unwrapRunuser],
  ['timeout', skipping(TIMEOUT, 1)],
  ['gtimeout', skipping(TIMEOUT, 1)],
  ['chroot', skipping(CHROOT, 1)],
  ['sudo', unwrapSudo],
  ['doas', unwrapSudo],
  ['run0', unwrapSudo],
  ['pkexec', unwrapSudo],
  ['env', unwrapEnv],
  ['command', unwrapCommand],
  ['xargs', unwrapXargs],
  ['parallel', unwrapParallel],
  ['flock', unwrapFlock],
  ['watch', unwrapWatch],
  ['script', inspectScript],
  ['su', inspectScripts(SU)],
  ['sg', inspectScripts(SU)],
  ['nix-shell', inspectScripts(NIX_SHELL)],
  ['npx', unwrapNpx],
  ['pnpx', unwrapNpx],
  ['bunx', unwrapNpx],
  ['dotenv', unwrapDotenv],
  ['dotenv-cli', unwrapDotenv],
  ['eval', inspectEval],
  ['ssh', inspectSsh],
  ['kubectl', inspectKubectl],
  ['oc', inspectKubectl],
  ['find', inspectFind],
  ['git', unwrapGit],
  ['busybox', alsoKept(unwrapBusybox)],
  ['toybox', alsoKept(unwrapMulticall)],
  ['strace', alsoKept(skipping(STRACE))],
  ['ltrace', alsoKept(skipping(LTRACE))],
  ['truss', alsoKept(skipping(TRUSS))],
  ['dtruss', alsoKept(skipping(TRUSS))],
  ['valgrind', alsoKept(skipping())],
  ['lldb', alsoKept(skipping(LLDB))],
  ['gdb', alsoKept(unwrapDebuggerArgs)],
  ['cgdb', alsoKept(unwrapDebuggerArgs)],
]);

export function isWrapper(program: string): boolean {
  return WRAPPERS.has(baseName(program));
}

export function unwrapOnce(call: WrapperCall): WrapperStep {
  const handler = WRAPPERS.get(baseName(call.argv[0]!)) ?? keepCommand;
  return handler(call);
}
