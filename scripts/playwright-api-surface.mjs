// Extracts the public API surface (classes, members, events) of the bundled playwright-core version
// from its official TypeScript declarations. Used by the Playwright compatibility audit.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(join(process.cwd(), 'packages/browser/package.json'));
const ts = require(require.resolve('typescript', { paths: [process.cwd()] }));
const pwDir = dirname(require.resolve('playwright-core/package.json'));
const version = JSON.parse(readFileSync(join(pwDir, 'package.json'), 'utf8')).version;
const file = join(pwDir, 'types/types.d.ts');
const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

const EVENT_METHODS = new Set(['on', 'once', 'addListener', 'removeListener', 'off', 'prependListener', 'waitForEvent']);
const classes = {};
function visit(node) {
  if ((ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) && node.name && /^[A-Z]/.test(node.name.text)) {
    const members = new Set();
    const events = new Set();
    for (const m of node.members) {
      const name = m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : null;
      if (!name || name.startsWith('_')) continue;
      if (EVENT_METHODS.has(name) && ts.isMethodSignature(m)) {
        const p = m.parameters[0];
        if (p?.type && ts.isLiteralTypeNode(p.type) && ts.isStringLiteral(p.type.literal)) events.add(p.type.literal.text);
        if (name !== 'waitForEvent') continue;
      }
      members.add(name);
    }
    const cur = (classes[node.name.text] ??= { members: [], events: [] });
    cur.members = [...new Set([...cur.members, ...members])].sort();
    cur.events = [...new Set([...cur.events, ...events])].sort();
  }
  ts.forEachChild(node, visit);
}
visit(sf);
// Keep the API classes (interfaces with methods), drop option bags.
const API = Object.fromEntries(Object.entries(classes).filter(([, v]) => v.members.some((m) => m !== 'toString') && v.members.length > 0));
process.stdout.write(JSON.stringify({ version, classes: API }, null, 2));
