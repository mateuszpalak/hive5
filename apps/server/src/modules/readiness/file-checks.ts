import { z } from 'zod';
import { readinessEvidence, type ReadinessItem, type ReadinessReason, type RepoFileEntry } from '@hive/contracts';
import { READ_LIMITS, type RepoFiles } from './repo-files.ts';

type WithoutPlace<T> = T extends unknown ? Omit<T, 'check' | 'at' | 'evidence'> & { evidence?: string } : never;
export type Finding = WithoutPlace<ReadinessItem>;
export type FileCheck = 'instructions' | 'tests' | 'lint' | 'types' | 'ci';

type Ecosystem = 'node' | 'python' | 'rust' | 'go' | 'jvm' | 'dotnet' | 'swift' | 'ruby' | 'php' | 'elixir';

const MANIFESTS: readonly [RegExp, Ecosystem][] = [
  [/^package\.json$/, 'node'],
  [/^(pyproject\.toml|setup\.py|requirements\.txt)$/, 'python'],
  [/^Cargo\.toml$/, 'rust'],
  [/^go\.mod$/, 'go'],
  [/^(pom\.xml|build\.gradle(\.kts)?)$/, 'jvm'],
  [/\.(csproj|fsproj|sln)$/, 'dotnet'],
  [/^Package\.swift$/, 'swift'],
  [/^Gemfile$/, 'ruby'],
  [/^composer\.json$/, 'php'],
  [/^mix\.exs$/, 'elixir'],
];
const MAX_MANIFEST_DEPTH = 4;
const GENERATED_OR_COPIED = /(^|\/)(node_modules|vendor|third_party|dist|build|target|\.venv|venv|fixtures?|testdata)\//;

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];
const CI_FILES =
  /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|\.buildkite\/pipeline\.ya?ml|\.travis\.yml|azure-pipelines\.yml|bitbucket-pipelines\.yml|Jenkinsfile|\.woodpecker\.ya?ml|\.drone\.yml)$/;
const PREFERRED_CI_FILE = /(ci|test|build|check)[^/]*$/i;
const CODE = String.raw`\.([cm]?[jt]sx?|vue|svelte|py|go|rs|java|kts?|cs|fs|swift|rb|php|exs?|sh)$`;
const TEST_FILES = new RegExp(String.raw`(^|/)(tests?|__tests__|spec)/.*${CODE}|[._-](test|spec)${CODE}|(^|/)test_[^/]+\.py$|Tests?\.(java|kt|cs|swift)$`);

interface CommandCheck {
  script: RegExp;
  config: RegExp;
  pythonTool: RegExp;
  builtIn: readonly Ecosystem[];
  expected: readonly Ecosystem[];
}

const LINT: CommandCheck = {
  script: /(^|[:_-])(lint|eslint|biome|oxlint)($|[:_-])/,
  config:
    /^(eslint\.config\.\w+|\.eslintrc(\.\w+)?|biome\.jsonc?|\.oxlintrc\.json|\.?ruff\.toml|\.flake8|\.pylintrc|\.golangci\.ya?ml|\.?clippy\.toml|\.rubocop\.yml|phpstan\.neon(\.dist)?|\.swiftlint\.yml|\.credo\.exs|checkstyle\.xml)$/,
  pythonTool: /^\[tool\.(ruff|pylint|flake8)\b/m,
  builtIn: ['rust', 'go'],
  expected: ['node', 'python'],
};
const TYPES: CommandCheck = {
  script: /(^|[:_-])(typecheck|type-check|check-types|types|tsc|mypy|pyright)($|[:_-])/,
  config: /^(tsconfig(\.[\w-]+)?\.json|mypy\.ini|\.mypy\.ini|pyrightconfig\.json|phpstan\.neon(\.dist)?)$/,
  pythonTool: /^\[tool\.(mypy|pyright|basedpyright|ty)\b/m,
  builtIn: ['rust', 'go', 'jvm', 'dotnet', 'swift'],
  expected: ['node', 'python'],
};
const TEST_SCRIPT = /^test($|[:_-])/;
const PLACEHOLDER_TEST = /no test specified/;

const packageSchema = z.object({ scripts: z.record(z.string(), z.unknown()).optional() });

interface Command {
  name: string;
  body: string;
  file: string;
}

interface Project {
  source: RepoFileEntry[];
  ecosystems: Set<Ecosystem>;
  commands: Command[];
  python: { file: string; text: string }[];
  complete: boolean;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const depthOf = (path: string): number => path.split('/').length;
const problem = (reason: ReadinessReason<'problem'>, evidence?: string): Finding => ({ state: 'problem', reason, ...(evidence ? { evidence } : {}) });
const unknown = (reason: ReadinessReason<'unknown'>): Finding => ({ state: 'unknown', reason });
const found = (evidence: string): Finding => ({ state: 'ok', reason: 'found', evidence: readinessEvidence(evidence) });

function packageCommands(file: string, text: string): Command[] | null {
  try {
    const parsed = packageSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    return Object.entries(parsed.data.scripts ?? {}).flatMap(([name, body]) => (typeof body === 'string' ? [{ name, body, file }] : []));
  } catch {
    return null;
  }
}

function targetCommands(file: string, text: string): Command[] {
  return [...text.matchAll(/^([A-Za-z][\w-]{0,60})(?:\s[^:=\n]{0,200})?:(?!=)/gm)].map((m) => ({ name: m[1]!, body: '', file }));
}

async function readProject(files: RepoFiles): Promise<Project> {
  const source = files.entries.filter((e) => !GENERATED_OR_COPIED.test(e.path));
  const manifests = source.filter((e) => depthOf(e.path) <= MAX_MANIFEST_DEPTH && MANIFESTS.some(([re]) => re.test(nameOf(e.path))));
  const ecosystems = new Set(manifests.flatMap((e) => MANIFESTS.flatMap(([re, ecosystem]) => (re.test(nameOf(e.path)) ? [ecosystem] : []))));
  const readable = source
    .filter((e) => /^(package\.json|pyproject\.toml|[Mm]akefile|[Jj]ustfile)$/.test(nameOf(e.path)) && depthOf(e.path) <= MAX_MANIFEST_DEPTH)
    .sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));
  const project: Project = { source, ecosystems, commands: [], python: [], complete: !files.truncated && readable.length <= READ_LIMITS.files };
  for (const { path, sha, size } of readable.slice(0, READ_LIMITS.files)) {
    const text = size <= READ_LIMITS.fileBytes ? await files.read(sha) : null;
    const name = nameOf(path);
    const commands = text === null ? null : name === 'package.json' ? packageCommands(path, text) : name === 'pyproject.toml' ? [] : targetCommands(path, text);
    if (text === null || commands === null) {
      project.complete = false;
      continue;
    }
    project.commands.push(...commands);
    if (name === 'pyproject.toml') project.python.push({ file: path, text });
  }
  return project;
}

function absent(project: Project, expected: readonly Ecosystem[], reason: ReadinessReason<'problem'>, evidence?: string): Finding {
  if (!project.complete) return unknown('incomplete');
  if (project.ecosystems.size === 0) return unknown('unknown_project');
  return expected.some((e) => project.ecosystems.has(e)) ? problem(reason, evidence && readinessEvidence(evidence)) : unknown('cannot_tell');
}

function commandCheck(project: Project, check: CommandCheck): Finding {
  const command = project.commands.find((c) => check.script.test(c.name));
  if (command) return found(`${command.file}: ${command.name}`);
  const config = project.source.find((e) => check.config.test(nameOf(e.path)));
  if (config) return found(config.path);
  const tool = project.python.find((p) => check.pythonTool.test(p.text));
  if (tool) return found(tool.file);
  if (project.ecosystems.size > 0 && [...project.ecosystems].every((e) => check.builtIn.includes(e))) return { state: 'ok', reason: 'built_in' };
  return absent(project, check.expected, 'not_found');
}

function testsCheck(project: Project): Finding {
  const command = project.commands.find((c) => TEST_SCRIPT.test(c.name) && !PLACEHOLDER_TEST.test(c.body));
  if (command) return found(`${command.file}: ${command.name}`);
  const file = project.source.find((e) => TEST_FILES.test(e.path));
  const hasStandardCommand = [...project.ecosystems].some((e) => e !== 'node');
  if (file && hasStandardCommand) return found(file.path);
  if (file) return absent(project, ['node'], 'no_command', file.path);
  if (project.ecosystems.has('rust')) return unknown(project.complete ? 'cannot_tell' : 'incomplete');
  return absent(project, [...project.ecosystems], 'not_found');
}

function instructionsCheck(files: RepoFiles): Finding {
  const present = INSTRUCTION_FILES.flatMap((path) => files.entries.filter((e) => e.path === path));
  const written = present.find((e) => e.size > 0);
  if (written) return found(written.path);
  if (present[0]) return problem('empty_file', present[0].path);
  return files.truncated ? unknown('incomplete') : problem('not_found');
}

function ciCheck(files: RepoFiles): Finding {
  const configs = files.entries.filter((e) => CI_FILES.test(e.path));
  const config = configs.find((e) => PREFERRED_CI_FILE.test(e.path)) ?? configs[0];
  if (config) return found(config.path);
  return files.truncated ? unknown('incomplete') : problem('not_found');
}

export async function checkFiles(files: RepoFiles): Promise<Record<FileCheck, Finding>> {
  const project = await readProject(files);
  return { instructions: instructionsCheck(files), tests: testsCheck(project), lint: commandCheck(project, LINT), types: commandCheck(project, TYPES), ci: ciCheck(files) };
}
