import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const BASELINE_FILE = path.join(HERE, 'size-baseline.json');
export const RECORD_ENV = 'HIVE_LINT_SIZE_RECORD';
export const RECORD_PREFIX = 'size-record:';

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const MAX_NAME = 60;

let cachedBaseline = null;

function loadBaseline() {
  cachedBaseline ??= JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
  return cachedBaseline;
}

function codeLinePrefix(sourceCode) {
  const lineCount = sourceCode.lines.length;
  const isCode = new Uint8Array(lineCount + 2);
  for (const token of sourceCode.ast.tokens) {
    if (token.type === 'JSXText' && token.value.trim() === '') continue;
    for (let line = token.loc.start.line; line <= token.loc.end.line; line++) isCode[line] = 1;
  }
  const prefix = new Uint32Array(lineCount + 2);
  for (let line = 1; line <= lineCount + 1; line++) prefix[line] = prefix[line - 1] + isCode[line];
  return (from, to) => prefix[to] - prefix[from - 1];
}

function shorten(text) {
  const flat = text.replace(/\s+/g, ' ');
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME)}...` : flat;
}

function keyName(key, sourceCode) {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'PrivateIdentifier') return `#${key.name}`;
  if (key.type === 'Literal') return String(key.value);
  return `[${shorten(sourceCode.getText(key))}]`;
}

function ownName(node, sourceCode) {
  if (node.id) return node.id.name;
  const parent = node.parent;
  switch (parent?.type) {
    case 'MethodDefinition':
    case 'PropertyDefinition': {
      const owner = parent.parent?.parent;
      const className = owner?.id?.name ?? '<class>';
      return `${className}.${keyName(parent.key, sourceCode)}`;
    }
    case 'Property':
      return keyName(parent.key, sourceCode);
    case 'VariableDeclarator':
      return parent.id.type === 'Identifier' ? parent.id.name : shorten(sourceCode.getText(parent.id));
    case 'AssignmentExpression':
      return shorten(sourceCode.getText(parent.left));
    case 'ExportDefaultDeclaration':
      return 'default';
    case 'CallExpression':
    case 'NewExpression': {
      const first = parent.arguments[0];
      const label = first && first !== node && first.type === 'Literal' ? `(${JSON.stringify(first.value)})` : '()';
      return `${shorten(sourceCode.getText(parent.callee))}${label}`;
    }
    default:
      return '<anonymous>';
  }
}

function qualifiedName(node, sourceCode) {
  const names = [ownName(node, sourceCode)];
  for (let up = node.parent; up; up = up.parent) {
    if (FUNCTION_TYPES.has(up.type)) names.unshift(ownName(up, sourceCode));
  }
  return names.join(' > ');
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Caps file and function size, with a ratchet baseline for the files that were over the limit when the rule came in (D92).' },
    schema: [
      {
        type: 'object',
        properties: {
          maxFileLines: { type: 'integer', minimum: 1 },
          maxFunctionLines: { type: 'integer', minimum: 1 },
        },
        required: ['maxFileLines', 'maxFunctionLines'],
        additionalProperties: false,
      },
    ],
    messages: {
      fileTooLong: 'File has {{lines}} code lines (limit {{limit}}). Split it by domain (D92).',
      fileGrew: 'File grew to {{lines}} code lines; its size baseline allows {{allowed}} (limit {{limit}}). Baselined files may only shrink (D92).',
      functionTooLong: 'Function {{name}} has {{lines}} code lines (limit {{limit}}). Split it (D92).',
      functionGrew: 'Function {{name}} grew to {{lines}} code lines; its size baseline allows {{allowed}} (limit {{limit}}). Baselined functions may only shrink (D92).',
      stale: 'The size baseline for this file is stale ({{detail}}). Run `npm run lint:baseline` to lower it (D92).',
      record: '{{payload}}',
    },
  },
  create(context) {
    const { maxFileLines, maxFunctionLines } = context.options[0];
    const sourceCode = context.sourceCode;
    const file = path.relative(ROOT, context.filename).split(path.sep).join('/');
    const recording = process.env[RECORD_ENV] === '1';
    const entry = recording ? undefined : loadBaseline()[file];
    const allowedFunctions = entry?.functions ?? {};
    const countLines = codeLinePrefix(sourceCode);
    const seen = new Map();
    const long = [];

    function onFunction(node) {
      const base = qualifiedName(node, sourceCode);
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      const name = count === 1 ? base : `${base} #${count}`;
      const lines = countLines(node.loc.start.line, node.loc.end.line);
      if (lines > maxFunctionLines) long.push({ node, name, lines });
    }

    return {
      FunctionDeclaration: onFunction,
      FunctionExpression: onFunction,
      ArrowFunctionExpression: onFunction,
      'Program:exit'() {
        const fileLines = countLines(1, sourceCode.lines.length);
        const top = { line: 1, column: 0 };
        if (recording) {
          const functions = Object.fromEntries(long.map((f) => [f.name, f.lines]));
          const payload = RECORD_PREFIX + JSON.stringify({ file, lines: fileLines > maxFileLines ? fileLines : null, functions });
          if (fileLines > maxFileLines || long.length > 0) context.report({ loc: top, messageId: 'record', data: { payload } });
          return;
        }
        const stale = [];
        if (fileLines > maxFileLines) {
          const allowed = entry?.lines;
          if (allowed === undefined) context.report({ loc: top, messageId: 'fileTooLong', data: { lines: fileLines, limit: maxFileLines } });
          else if (fileLines > allowed) context.report({ loc: top, messageId: 'fileGrew', data: { lines: fileLines, allowed, limit: maxFileLines } });
          else if (fileLines < allowed) stale.push(`file ${allowed} -> ${fileLines} lines`);
        } else if (entry?.lines !== undefined) {
          stale.push(`file is under the limit at ${fileLines} lines`);
        }
        const current = new Map(long.map((f) => [f.name, f]));
        for (const f of long) {
          const allowed = allowedFunctions[f.name];
          const loc = { start: f.node.loc.start, end: f.node.loc.start };
          if (allowed === undefined) context.report({ loc, messageId: 'functionTooLong', data: { name: f.name, lines: f.lines, limit: maxFunctionLines } });
          else if (f.lines > allowed) context.report({ loc, messageId: 'functionGrew', data: { name: f.name, lines: f.lines, allowed, limit: maxFunctionLines } });
          else if (f.lines < allowed) stale.push(`${f.name} ${allowed} -> ${f.lines} lines`);
        }
        for (const name of Object.keys(allowedFunctions)) {
          if (!current.has(name)) stale.push(`${name} is gone or under the limit`);
        }
        if (stale.length > 0) context.report({ loc: top, messageId: 'stale', data: { detail: stale.join('; ') } });
      },
    };
  },
};

export default rule;
