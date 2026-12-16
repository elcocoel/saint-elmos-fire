// The JS/TS half of check_platform_boundary.py: parses each file with the TypeScript compiler and reports every read
// of the operating system's identity. Reads {root, files, entries, typescript} as JSON on stdin; writes
// {findings, reachable} as JSON on stdout. Types, comments and strings are never read as code.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const request = JSON.parse(fs.readFileSync(0, 'utf8'));
const ts = require(request.typescript);

// The identities, per source. `process` is Node's global; `os` the module; `navigator` the browser's.
const PROCESS = new Set(['platform', 'arch']);
const OS = new Set(['platform', 'type', 'arch', 'release', 'version', 'machine']);
const NAVIGATOR = new Set(['platform', 'userAgent', 'userAgentData', 'oscpu', 'appVersion']);
// Lookups by identifier text use objects without a prototype, so `constructor` or `toString` never match.
const table = (entries) => Object.assign(Object.create(null), entries);
const MODULES = table({ os: 'os', 'node:os': 'os', process: 'process', 'node:process': 'process' });
const GLOBALS = table({ process: 'process', navigator: 'navigator' });
const HOSTS = new Set(['globalThis', 'window', 'self', 'global']);
const ATTRS = table({ process: PROCESS, os: OS, navigator: NAVIGATOR });

function kindOf(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.ts') || file.endsWith('.mts') || file.endsWith('.cts')) return ts.ScriptKind.TS;
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function requireOf(node) {
  // require('os') / require("node:os")
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require'
      && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
    return MODULES[node.arguments[0].text];
  }
  return undefined;
}

function scan(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kindOf(file));
  const sources = table({});  // local name -> 'process' | 'os' | 'navigator'
  const names = table({});    // local name -> 'os.platform' etc.
  const found = [];
  const add = (node, what) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push({ file, line: line + 1, col: character + 1, kind: what });
  };
  // What an expression is: a source object ('process', 'os', 'navigator') or nothing.
  const sourceOf = (expr) => {
    while (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr) || ts.isAsExpression(expr)) expr = expr.expression;
    if (ts.isIdentifier(expr)) return sources[expr.text] ?? (expr.text in sources ? undefined : GLOBALS[expr.text]);
    const req = requireOf(expr);
    if (req) return req;
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && HOSTS.has(expr.expression.text)) {
      return GLOBALS[expr.name.text];
    }
    return undefined;
  };
  const memberName = (node) => ts.isPropertyAccessExpression(node) ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text
    : undefined;
  const bindPattern = (pattern, from, at) => {
    for (const el of pattern.elements) {
      if (!ts.isBindingElement(el) || !ts.isIdentifier(el.name)) continue;
      const key = el.propertyName ? (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : undefined) : el.name.text;
      if (key && ATTRS[from].has(key)) { names[el.name.text] = `${from}.${key}`; add(at, `${from}.${key}`); }
    }
  };

  // Bindings first, wherever they are, so a use above a nested import or alias is still seen.
  const bind = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && node.importClause && !node.importClause.isTypeOnly) {
      const module = MODULES[node.moduleSpecifier.text];
      const clause = node.importClause;
      if (module) {
        if (clause.name) sources[clause.name.text] = module;
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) sources[bindings.name.text] = module;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly) continue;
            const imported = (el.propertyName ?? el.name).text;
            if (ATTRS[module].has(imported)) { names[el.name.text] = `${module}.${imported}`; add(el, `import ${module}.${imported}`); }
          }
        }
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
        && ts.isStringLiteralLike(node.moduleReference.expression) && MODULES[node.moduleReference.expression.text]) {
      sources[node.name.text] = MODULES[node.moduleReference.expression.text];
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const from = sourceOf(node.initializer);
      if (from && ts.isIdentifier(node.name)) sources[node.name.text] = from;
      else if (from && ts.isObjectBindingPattern(node.name)) bindPattern(node.name, from, node.name);
    }
    ts.forEachChild(node, bind);
  };
  bind(source);

  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;  // types never run; imports were read above
    const attr = memberName(node);
    if (attr !== undefined) {
      const from = sourceOf(node.expression);
      if (from && ATTRS[from].has(attr)) add(node, `${from}.${attr}`);
      // process.env.OS === 'Windows_NT'
      if (attr === 'OS' && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))
          && memberName(node.expression) === 'env' && sourceOf(node.expression.expression) === 'process') add(node, 'process.env.OS');
    } else if (ts.isIdentifier(node) && names[node.text] && !isDeclarationName(node)) {
      add(node, names[node.text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { source, found };
}

function isDeclarationName(node) {
  const p = node.parent;
  return (ts.isBindingElement(p) && (p.name === node || p.propertyName === node))
    || (ts.isImportSpecifier(p)) || (ts.isPropertyAccessExpression(p) && p.name === node)
    || (ts.isPropertyAssignment(p) && p.name === node);
}

// The page Vite bundles: everything reached from the entries through relative, `@/` and `@elmo/<pkg>/` imports.
function resolveFrom(root, from, spec) {
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(path.join(root, from)), spec);
  else if (spec === '@/settings/manifest/constellation-settings.manifest.json') base = path.join(root, 'packages/tokens/src/theme-catalog.ts');
  else if (spec.startsWith('@/')) base = path.join(root, 'packages/composer-voice/lift/src', spec.slice(2));
  else if (/^@elmo\/[^/]+\//.test(spec)) { const [, pkg, rest] = spec.match(/^@elmo\/([^/]+)\/(.*)$/); base = path.join(root, 'packages', pkg, 'src', rest); }
  else return undefined;
  base = base.replace(/\?.*$/, '');
  for (const candidate of [base, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'].map((e) => base + e)]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.relative(root, candidate).split(path.sep).join('/');
  }
  return undefined;
}

function reach(root, entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    seen.add(file);
    const info = ts.preProcessFile(fs.readFileSync(path.join(root, file), 'utf8'), true, true);
    const specs = info.importedFiles.map((f) => f.fileName);
    // new URL('./worker.ts', import.meta.url) and new Worker(...) are bundled too.
    for (const m of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g)) specs.push(m[1]);
    for (const spec of specs) {
      const target = resolveFrom(root, file, spec);
      if (target) queue.push(target);
    }
  }
  return [...seen].sort();
}

// Every file the page reaches is read, also one outside the folders the caller listed.
const reachable = reach(request.root, request.entries);
const listed = new Set(request.files);
const exempt = new Set(request.exempt ?? []);
const outside = reachable.filter((f) => !listed.has(f) && !exempt.has(f));
const findings = [];
for (const file of [...request.files, ...outside]) {
  findings.push(...scan(file, fs.readFileSync(path.join(request.root, file), 'utf8')).found);
}
process.stdout.write(JSON.stringify({ findings, reachable, outside }));
