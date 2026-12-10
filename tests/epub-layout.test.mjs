import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

test('main reader grid and flex children are allowed to shrink to the window', () => {
  assert.match(css, /\.app-shell\{[^}]*grid-template-rows:minmax\(0,1fr\)/);
  assert.match(css, /\.main-area\{[^}]*min-height:0/);
  assert.match(css, /\.reader-viewport\{[^}]*min-height:0;height:0/);
});

test('EPUB viewport keeps a bounded internal scroll container', () => {
  assert.match(css, /\.reader\.epub-reader \.epub-container\{[^}]*height:100%;[^}]*overflow-y:auto/);
});
