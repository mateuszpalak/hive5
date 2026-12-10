const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Web API calls validate the response with a schema instead of asserting its type (PLQ-422, D92).' },
    schema: [],
    messages: {
      untyped: 'api.{{method}}<T>() asserts the response type without checking it. Pass a response schema from @hive/contracts instead: api.{{method}}(path, {{body}}schema) (D92).',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (!node.typeArguments || callee.type !== 'MemberExpression' || callee.computed) return;
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'api') return;
        if (callee.property.type !== 'Identifier' || !METHODS.has(callee.property.name)) return;
        const method = callee.property.name;
        const body = method === 'get' || method === 'delete' ? '' : 'body, ';
        context.report({ node: node.typeArguments, messageId: 'untyped', data: { method, body } });
      },
    };
  },
};

export default rule;
