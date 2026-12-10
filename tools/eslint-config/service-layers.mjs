import path from 'node:path';

const REGISTRY_API = new Set(['provide', 'has', 'optional', 'get']);

const isRegistry = (node) =>
  (node.type === 'Identifier' && node.name === 'services') || (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && node.property.name === 'services');

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'A server module reaches a service of a higher layer only through a port.' },
    schema: [
      {
        type: 'object',
        properties: {
          modulesRoot: { type: 'string' },
          layers: { type: 'object', additionalProperties: { type: 'number' } },
          hint: { type: 'string' },
        },
        required: ['modulesRoot', 'layers'],
        additionalProperties: false,
      },
    ],
    messages: {
      upward: 'Module "{{own}}" must not use the "{{target}}" service: "{{target}}" is a higher layer. {{hint}}',
    },
  },
  create(context) {
    const { modulesRoot, layers, hint = '' } = context.options[0];
    const rel = path.relative(modulesRoot, context.filename);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return {};
    const own = rel.split(path.sep)[0];
    const ownLayer = layers[own];
    if (ownLayer === undefined) return {};

    function check(node, target) {
      const layer = layers[target];
      if (layer !== undefined && layer > ownLayer) context.report({ node, messageId: 'upward', data: { own, target, hint } });
    }

    return {
      MemberExpression(node) {
        if (node.computed || node.property.type !== 'Identifier' || !isRegistry(node.object)) return;
        const name = node.property.name;
        if (!REGISTRY_API.has(name)) {
          check(node.property, name);
          return;
        }
        const call = node.parent;
        const arg = call?.type === 'CallExpression' && call.callee === node ? call.arguments[0] : null;
        if (arg?.type === 'Literal' && typeof arg.value === 'string') check(arg, arg.value);
      },
    };
  },
};

export default { meta: { name: 'hive' }, rules: { 'service-layers': rule } };
