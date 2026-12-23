import { describe, expect, it } from 'vitest';
import { checkExpression, evaluate, evaluateBool, ExpressionError, resolvePath, type MatchText } from './expression.ts';
import { runMatcher, withMatches } from './matches.ts';
import { renderDeep, renderTemplate, templateVariables } from './template.ts';
import { artifactSpec, extractJsonBlock } from './executors.ts';

const scope = {
  decision: 'approve',
  result: true,
  count: 3,
  task: { title: 'Login Google', priority: 'high', labels: ['bug', 'auth'], number: 12 },
  steps: { review: { result: 'LGTM', status: 'succeeded', output: { score: 8 } }, 'code-review': { result: 'ok' } },
  empty: '',
  list: [],
  nested: { a: { b: { c: 42 } } },
};

describe('expression evaluator', () => {
  it.each([
    ['decision == "approve"', true],
    ["decision == 'reject'", false],
    ['decision != "reject"', true],
    ['decision === "approve"', true],
    ['count > 2 && count <= 3', true],
    ['count > 5 || task.priority == "high"', true],
    ['count >= 4 or false', false],
    ['not (count > 5)', true],
    ['!result', false],
    ['task.priority in ["high", "urgent"]', true],
    ['task.priority not in ["high", "urgent"]', false],
    ['task.labels contains "bug"', true],
    ['task.labels not contains "ui"', true],
    ['task.title contains "google"', true],
    ['task.title startsWith "log"', true],
    ['task.title endsWith "Google"', true],
    ['len(task.labels) == 2', true],
    ['len(task.title) > 5', true],
    ['empty(empty) and empty(list) and not empty(task)', true],
    ['exists(task.number) && !exists(task.missing)', true],
    ['steps.review.output.score >= 8', true],
    ['steps["code-review"].result == "ok"', true],
    ['steps.code-review.result == "ok"', true],
    ['task.labels[0] == "bug"', true],
    ['nested.a.b.c == 42', true],
    ['nested.a.b.c == "42"', true],
    ['count + 1 == 4', true],
    ['count * 2 - 1 == 5', true],
    ['10 / 0 == 0', true],
    ['{{task.priority}} == "high"', true],
    ['lower(task.title) == "login google"', true],
    ['upper("a") == "A"', true],
    ['true', true],
    ['null == undefined', true],
    ['missing.deep.path == null', true],
  ])('%s → %s', (expr, expected) => {
    expect(evaluateBool(expr, scope)).toBe(expected);
  });

  it('respects precedence (and binds tighter than or)', () => {
    expect(evaluate('true || false && false', {})).toBe(true);
    expect(evaluate('(true || false) && false', {})).toBe(false);
    expect(evaluate('1 + 2 * 3', {})).toBe(7);
    expect(evaluate('-count + 5', scope)).toBe(2);
  });

  it('returns values, not only booleans', () => {
    expect(evaluate('task.title', scope)).toBe('Login Google');
    expect(evaluate('[1, "a", true]', scope)).toEqual([1, 'a', true]);
    expect(evaluate('"a" + count', scope)).toBe('a3');
  });

  it('never exposes prototype members', () => {
    expect(evaluate('task.constructor', scope)).toBeUndefined();
    expect(evaluate('task.__proto__', scope)).toBeUndefined();
    expect(evaluate('task["constructor"]', scope)).toBeUndefined();
    expect(evaluate('toString', scope)).toBeUndefined();
    expect(evaluate('task.labels.length', scope)).toBe(2);
  });

  it('rejects unknown functions and bad syntax with readable messages', () => {
    expect(() => evaluate('process.exit(1)', scope)).toThrow(ExpressionError);
    expect(() => evaluate('eval("1")', scope)).toThrow(/Unknown function/);
    expect(() => evaluate('a ==', scope)).toThrow(/Incomplete/);
    expect(() => evaluate('"abc', scope)).toThrow(/Unclosed/);
    expect(() => evaluate('a # b', scope)).toThrow(/Unexpected character/);
    expect(() => evaluate('(a', scope)).toThrow(/Expected/);
    expect(checkExpression('a b')).toMatch(/Unexpected/);
    expect(checkExpression('')).toMatch(/Empty/);
    expect(checkExpression('a == 1')).toBeNull();
  });

  it('an unclosed tag costs linear time', () => {
    const started = performance.now();
    for (const text of [`{{${' '.repeat(100_000)}`, '{{'.repeat(50_000)]) expect(renderDeep(text, scope)).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  describe('matches', () => {
    const run = <T>(compute: (match: MatchText) => T) => withMatches(runMatcher('org'), compute);

    it('uses JavaScript patterns, case-insensitively', async () => {
      expect(await run((match) => evaluate('task.title matches "^log.*gle$"', scope, match))).toBe(true);
      expect(await run((match) => evaluate('"abab" matches "^(ab)\\\\1$" and "x1" matches "(?<=x)1"', {}, match))).toBe(true);
      expect(await run((match) => evaluate('"x" matches "("', {}, match))).toBe(false);
    });

    it('resolves a match that depends on another one, in templates too', async () => {
      expect(await run((match) => evaluate('("a" matches "a") matches "true"', {}, match))).toBe(true);
      expect(await run((match) => renderDeep({ a: ['{{ task.title matches "google" }}', 'is {{ task.title matches "nope" }}'] }, scope, undefined, match))).toEqual({ a: [true, 'is false'] });
    });

    it('a pattern that backtracks without end fails and leaves the event loop free', async () => {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 10);
      await expect(run((match) => evaluate('text matches "^(a+)+$"', { text: `${'a'.repeat(60)}!` }, match))).rejects.toThrow(/took too long/);
      clearInterval(timer);
      expect(ticks).toBeGreaterThan(5);
    });
  });

  it('resolves dotted paths', () => {
    expect(resolvePath(scope, 'nested.a.b.c')).toBe(42);
    expect(resolvePath(scope, 'task.labels.1')).toBe('auth');
    expect(resolvePath(scope, 'nope.x')).toBeUndefined();
  });
});

describe('templates', () => {
  it('renders variables, filters and reports missing ones', () => {
    const r = renderTemplate('Task {{ task.title }} (#{{task.number}}) - {{ task.labels | join: ", " }} {{missing}}', scope);
    expect(r.text).toBe('Task Login Google (#12) - bug, auth ');
    expect(r.missing).toEqual(['missing']);
    expect(r.errors).toEqual([]);
  });

  it('supports default/upper/lower/trim/json/truncate filters', () => {
    expect(renderTemplate('{{ missing | default: "none" }}', scope).text).toBe('none');
    expect(renderTemplate('{{ task.priority | upper }}', scope).text).toBe('HIGH');
    expect(renderTemplate('{{ task.title | lower }}', scope).text).toBe('login google');
    expect(renderTemplate('{{ task.title | truncate: 4 }}', scope).text).toBe('Logi…');
    expect(renderTemplate('{{ nested.a | json }}', scope).text).toContain('"c": 42');
    expect(renderTemplate('{{ decision == "approve" || false }}', scope).text).toBe('true');
  });

  it('reports errors instead of throwing', () => {
    const r = renderTemplate('a {{ x | nope }} b {{ ( }}', scope);
    expect(r.text).toBe('a  b ');
    expect(r.errors).toHaveLength(2);
  });

  it('renders objects as JSON and keeps raw types for whole-value placeholders', () => {
    expect(renderTemplate('{{{task.title}}} {{ }} {{open', scope).text).toBe('}  {{open');
    expect(renderTemplate('{{task.labels}}', scope).text).toBe('["bug","auth"]');
    const report = { missing: [] as string[], errors: [] as string[] };
    const out = renderDeep({ n: '{{task.number}}', s: 'PR #{{task.number}}', arr: ['{{task.labels}}'], deep: { x: '{{nope}}' }, keep: 5 }, scope, report);
    expect(out).toEqual({ n: 12, s: 'PR #12', arr: [['bug', 'auth']], deep: { x: '' }, keep: 5 });
    expect(report.missing).toEqual(['nope']);
  });

  it('lists template variables', () => {
    expect(templateVariables('{{a.b}} {{ c | default: "x" }} {{a.b}}')).toEqual(['a.b', 'c']);
  });
});

describe('agent output conventions', () => {
  it('extracts the trailing ```json block of an agent answer', () => {
    expect(extractJsonBlock('Text\n```json\n{"verdict": "approve", "n": 2}\n```')).toEqual({ verdict: 'approve', n: 2 });
    expect(extractJsonBlock('```json\n{"a": 1}\n```\nmiddle\n```json\n{"b": 2}\n```')).toEqual({ b: 2 });
    expect(extractJsonBlock('```json\n[1,2]\n```')).toBeNull();
    expect(extractJsonBlock('Result:\n{"passed": true}')).toEqual({ passed: true });
    expect(extractJsonBlock('no json')).toBeNull();
    expect(extractJsonBlock('```json\n{broken\n```')).toBeNull();
  });

  it('reads artifact specs in both formats', () => {
    const node = { id: 'review', kind: 'agent' as const, label: 'Review', position: { x: 0, y: 0 }, config: {} };
    expect(artifactSpec({ artifact: { key: 'prd', type: 'prd', title: 'PRD' } }, node)).toEqual({ name: 'prd', title: 'PRD', docType: 'prd' });
    expect(artifactSpec({ artifact: { name: 'x', type: 'weird' } }, node)).toEqual({ name: 'x', title: 'Review', docType: 'artifact' });
    expect(artifactSpec({ artifact: { name: 'rules', type: 'guideline' } }, node)).toEqual({ name: 'rules', title: 'Review', docType: 'artifact' });
    expect(artifactSpec({ artifact: true }, node)).toEqual({ name: 'review', title: 'Review', docType: 'artifact' });
    expect(artifactSpec({}, node)).toBeNull();
  });
});
