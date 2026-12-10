const SETTING = /^HIVE5?_/;

const isProcessEnv = (node) =>
  node?.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && node.object.name === 'process' && node.property.type === 'Identifier' && node.property.name === 'env';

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
