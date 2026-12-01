/**
 * `hive/no-process-env` (PLQ-530): server settings go through `HiveConfig` (`apps/server/src/core/config.ts`),
 * never through `process.env`. A module that reads `process.env['HIVE_…']` ignores what a test passes
 * to `createTestApp({ env })`, so the test silently checks something else.
 *
 * - `mode: 'source'` (default): every use of `process.env` is an error, except a spread into an
 *   object literal (`{ ...process.env, GIT_TERMINAL_PROMPT: '0' }`): that passes the environment on to
 *   a child process and reads no setting.
 * - `mode: 'test'`: reading is fine (test switches like TEST_LOG_LEVEL); writing or deleting a
 *   `HIVE_*` / `HIVE5_*` variable is an error, because the server reads its settings from the config
 *   built by `createTestApp({ env })` / `loadConfig({...})`. `allowKeys` lists the variables read by
 *   something other than the server config (e.g. a plugin), each with the reason.
 */

const SETTING = /^HIVE5?_/;

const isProcessEnv = (node) =>
  node?.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && node.object.name === 'process' && node.property.type === 'Identifier' && node.property.name === 'env';

/** The key of `process.env.X` / `process.env['X']`, or null when it is not a static key. */
function staticKey(member) {
  if (!member.computed && member.property.type === 'Identifier') return member.property.name;
  if (member.computed && member.property.type === 'Literal' && typeof member.property.value === 'string') return member.property.value;
  return null;
}

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Server code reads settings from ctx.config (HiveConfig), not from process.env.' },
    schema: [
      {
        type: 'object',
        properties: {
          mode: { enum: ['source', 'test'] },
          allowKeys: { type: 'object', additionalProperties: { type: 'string' } },
          hint: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      read: 'Do not use process.env here. {{hint}}',
      write: 'Setting {{key}} in process.env does not reach the server config. {{hint}}',
    },
  },
  create(context) {
    const { mode = 'source', allowKeys = {}, hint = '' } = context.options[0] ?? {};
    return {
      MemberExpression(node) {
        if (!isProcessEnv(node)) return;
        const parent = node.parent;
        if (mode === 'source') {
          if (parent?.type === 'SpreadElement' && parent.parent?.type === 'ObjectExpression') return;
          context.report({ node, messageId: 'read', data: { hint } });
          return;
        }
        // test mode: process.env.X = …, process.env['X'] = …, delete process.env.X, Object.assign(process.env, …)
        if (parent?.type === 'MemberExpression' && parent.object === node) {
          const key = staticKey(parent);
          const writes = (parent.parent?.type === 'AssignmentExpression' && parent.parent.left === parent) || (parent.parent?.type === 'UnaryExpression' && parent.parent.operator === 'delete');
          if (!writes) return;
          if (key !== null && (!SETTING.test(key) || Object.hasOwn(allowKeys, key))) return;
          context.report({ node: parent, messageId: 'write', data: { key: key ?? 'a variable', hint } });
          return;
        }
        if (
          parent?.type === 'CallExpression' &&
          parent.arguments[0] === node &&
          parent.callee.type === 'MemberExpression' &&
          parent.callee.object.type === 'Identifier' &&
          parent.callee.object.name === 'Object'
        ) {
          context.report({ node, messageId: 'write', data: { key: 'process.env', hint } });
        }
      },
    };
  },
};

export default rule;
