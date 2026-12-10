import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getEpubRenderOptions } from '../src/epub-render-options.js';

test('continuous EPUB mode uses continuous manager and a continuous scroll flow', () => {
  assert.deepEqual(getEpubRenderOptions('continuous'), {
    width: '100%', height: '100%', flow: 'scrolled-continuous',
    manager: 'continuous', spread: 'none', allowScriptedContent: false
  });
});

test('paginated EPUB mode keeps the same manager so changing modes is safe', () => {
  const options = getEpubRenderOptions('pages');
  assert.equal(options.flow, 'paginated');
  assert.equal(options.manager, 'continuous');
});

test('EPUB viewport has bounded height and the outer viewport does not steal scrolling', async () => {
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.reader-viewport\.epub-viewport\s*\{\s*overflow:hidden\s*\}/);
  assert.match(css, /\.reader\.epub-reader\s*\{[^}]*height:100%/);
  assert.match(css, /\.reader\.epub-reader \.epub-container\s*\{[^}]*height:100%/);
});
