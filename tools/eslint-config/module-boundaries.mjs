import path from 'node:path';

/**
 * `hive/module-boundaries`: a file inside `<srcRoot>/modules/<name>/` may import
 *  - anything inside its own module,
 *  - the paths listed in `allow` (relative to srcRoot, without extension; a directory allows its subtree),
 *  - packages (bare specifiers are checked by `no-restricted-imports`, not here).
 * Importing another module (`modules/<other>/...`) is always an error. With `allowAnyOutsideModules`
 * (tests) any other path inside srcRoot is allowed, but another module still is not.
 *
 * Relative specifiers and the configured aliases (`@/` → srcRoot) are resolved against the file, so
 * `../../agents/types.ts` and `@/modules/agents/types` are both caught — a glob on the specifier
 * string cannot tell "own module" from "other module".
 */

const EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/;

const stripExt = (p) => p.replace(EXTENSIONS, '');

function resolveSpecifier(spec, fromFile, aliases) {
  if (spec.startsWith('./') || spec.startsWith('../')) return path.resolve(path.dirname(fromFile), spec);
  for (const [prefix, target] of Object.entries(aliases)) {
    if (spec === prefix.replace(/\/$/, '') || spec.startsWith(prefix)) return path.join(target, spec.slice(prefix.length));
  }
  return null;
}

const isWithin = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep modules isolated: no imports of other modules or of app internals outside an allowlist.' },
    schema: [
      {
        type: 'object',
        properties: {
          srcRoot: { type: 'string' },
          aliases: { type: 'object', additionalProperties: { type: 'string' } },
          allow: { type: 'array', items: { type: 'string' } },
          allowAnyOutsideModules: { type: 'boolean' },
          hint: { type: 'string' },
        },
        required: ['srcRoot'],
        additionalProperties: false,
      },
    ],
    messages: {
      otherModule: 'Module "{{own}}" must not import module "{{other}}" ({{spec}}). {{hint}}',
      outside: 'Module "{{own}}" must not import "{{spec}}" (app internals). {{hint}}',
    },
  },
  create(context) {
    const { srcRoot, aliases = {}, allow = [], allowAnyOutsideModules = false, hint = '' } = context.options[0];
    const modulesDir = path.join(srcRoot, 'modules');
    const filename = context.filename;
    if (!isWithin(filename, modulesDir)) return {};
    const own = path.relative(modulesDir, filename).split(path.sep)[0];
    if (!own || own === path.basename(filename)) return {};
    const allowed = allow.map((a) => stripExt(path.join(srcRoot, a)));

    function check(node, spec) {
      if (typeof spec !== 'string') return;
      const resolved = resolveSpecifier(spec, filename, aliases);
      if (!resolved || !isWithin(resolved, srcRoot)) return;
      if (isWithin(resolved, path.join(modulesDir, own))) return;
      if (isWithin(resolved, modulesDir)) {
        const other = path.relative(modulesDir, resolved).split(path.sep)[0];
        context.report({ node, messageId: 'otherModule', data: { own, other, spec, hint } });
        return;
      }
      if (allowAnyOutsideModules) return;
      const target = stripExt(resolved);
      if (allowed.some((a) => target === a || isWithin(target, a))) return;
      context.report({ node, messageId: 'outside', data: { own, spec, hint } });
    }

    const fromSource = (node) => node.source && check(node.source, node.source.value);
    return {
      ImportDeclaration: fromSource,
      ExportNamedDeclaration: fromSource,
      ExportAllDeclaration: fromSource,
      ImportExpression: (node) => node.source.type === 'Literal' && check(node.source, node.source.value),
      TSImportType: (node) => {
        const lit = node.argument?.type === 'TSLiteralType' ? node.argument.literal : node.argument;
        if (lit?.type === 'Literal') check(lit, lit.value);
      },
    };
  },
};

export default { meta: { name: 'hive' }, rules: { 'module-boundaries': rule } };
