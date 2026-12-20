import { SourceTextModule } from 'node:vm';
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

const allowed = { web: ['sessions','identity'], sessions: ['model', 'store','identity'], identity: ['store'], model: [], store: [] };

function lint(path, source) {
  const owner = path.split('/')[1];
  const reject = offset => {
    const line = source.slice(0, offset).split('\n').length;
    throw Error(`A-01 ${path}:${line} use static imports Web → Sessions/Identity, Sessions → Model/Store/Identity, Identity → Store; SDK only in Model, pg only in Store`);
  };
  const dynamic = /\b(?:import|require)\s*(?:\/\*[\s\S]*?\*\/\s*)?\(/.exec(source);
  if (dynamic) reject(dynamic.index);
  for (const { specifier } of new SourceTextModule(source).moduleRequests) {
    if (specifier.startsWith('node:') && specifier !== 'node:module') continue;
    if (specifier === 'pg' && owner === 'store') continue;
    if (owner === 'web' && ['markdown-it', 'sanitize-html', 'highlight.js'].includes(specifier)) continue;
    if (specifier === '@github/copilot-sdk' && owner === 'model') continue;
    if (specifier.startsWith('.') && !/[\\%?#]/.test(specifier)) {
      const [root, target] = posix.join(posix.dirname(path), specifier).split('/');
      if (root === 'src' && (owner === target || allowed[owner]?.includes(target))) continue;
    }
    reject(source.indexOf(specifier));
  }
}

test('A-01 production edges', () => {
  for (const name of readdirSync('src', { recursive: true })) {
    if (/\.[cm]?js$/.test(name)) {
      const path = 'src/' + name.replaceAll('\\', '/');
      lint(path, readFileSync(path, 'utf8'));
    }
  }
});

test('A-01 valid and forbidden fixtures carry line and remediation', () => {
  lint('src/model/ok.js', `import { CopilotClient } from '@github/copilot-sdk'`);
  lint('src/web/ok.js', `import '../sessions/index.js'`);
  for (const [from, to] of [['web','identity'],['sessions','identity'],['identity','store']]) {
    lint(`src/${from}/ok.js`, `import '../${to}/index.js'`);
    assert.throws(() => lint(`src/${to}/bad.js`, `import '../${from}/index.js'`),
      new RegExp(`A-01 src/${to}/bad.js:1 .*Identity`));
  }
  assert.throws(() => lint('src/identity/bad.js', `import '@github/copilot-sdk'`), /A-01 src\/identity\/bad.js:1 .*SDK/);
  for (const lib of ['markdown-it', 'sanitize-html', 'highlight.js']) {
    lint('src/web/render.js', `import '${lib}'`);
    assert.throws(() => lint('src/model/bad.js', `import '${lib}'`), /A-01 src\/model\/bad.js:1 .*Web/);
  }
  lint('src/store/ok.js', `import pg from 'pg'`);
  assert.throws(() => lint('src/sessions/bad.js', `import 'pg'`), /A-01 src\/sessions\/bad.js:1 .*Store/);
  for (const snippet of [
    `import 'pg'`,
    `import '@github/copilot-sdk'`,
    `export * from '../store/index.js'`,
    `import '../model/index.js'`,
    `import('@github/copilot-sdk')`,
    `require('../store/index.js')`
  ]) {
    assert.throws(() => lint('src/web/bad.js', '\n' + snippet), /A-01 src\/web\/bad.js:2 use static imports/);
  }
});
