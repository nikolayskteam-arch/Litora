const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
const src = path.join(__dirname, '../src');
const sources = new Map(fs.readdirSync(src, { recursive: true })
  .filter(name => name.endsWith('.js'))
  .map(name => [name, fs.readFileSync(path.join(src, name), 'utf8')]));
const js = [...sources.values()].join('\n');
const css = fs.readFileSync(path.join(__dirname, '../src/style.css'), 'utf8');

test('HTML element IDs are unique', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate id attributes in index.html');
});

test('every statically referenced element ID exists in the HTML or a known template', () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const templateIds = new Set(['book-status','book-collection','toggle-favorite','delete-book']);
  const references = [...js.matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]);
  const missing = [...new Set(references)].filter(id => !ids.has(id) && !templateIds.has(id));
  assert.deepEqual(missing, []);
});

test('the Electron package includes every main-process source dependency', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
  for (const file of ['main.cjs','preload.cjs','storage-utils.cjs']) {
    assert.ok(pkg.build.files.includes(file), `${file} missing from electron-builder files`);
  }
});


test('sidebar omits redundant local/cloud status and keeps the data-folder action', () => {
  assert.doesNotMatch(html, /Локально\s*·\s*без облака|Локальное хранение|Работа без интернета/i);
  assert.match(html, /id="show-data"/);
});

test('reader keeps one progress counter and exposes the new scroll controls', () => {
  assert.equal([...html.matchAll(/id="progress-label"/g)].length, 1);
  for (const id of ['auto-scroll-toggle','setting-scroll-speed','setting-smooth-scroll','setting-auto-scroll-speed']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(js, /getEpubProgress\(location, book\)/);
  assert.match(js, /function startAutoScroll\(\)/);
  assert.match(js, /event\.key === 'PageDown'/);
});

test('EPUB manager scroll container is not covered by global smooth scrolling', () => {
  assert.doesNotMatch(css, /\.smooth-scroll[^{}]*\.epub-container/);
});

test('renderer modules have no circular static imports', async () => {
  const { parseSync } = await import('vite');
  const visited = new Set();
  function visit(name, parents) {
    if (visited.has(name)) return;
    const chain = [...parents, name];
    assert.ok(!parents.includes(name), 'circular import: ' + chain.join(' -> '));
    assert.ok(sources.has(name), 'missing module: ' + name);
    const { staticImports, staticExports } = parseSync(name, sources.get(name)).module;
    const requests = [...staticImports, ...staticExports.flatMap(item => item.entries)];
    for (const { moduleRequest } of requests) {
      const specifier = moduleRequest?.value;
      if (specifier?.startsWith('.') && specifier.endsWith('.js')) {
        visit(path.join(path.dirname(name), specifier), chain);
      }
    }
    visited.add(name);
  }
  for (const name of sources.keys()) visit(name, []);
});
