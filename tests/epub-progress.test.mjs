import test from 'node:test';
import assert from 'node:assert/strict';
import { getEpubProgress } from '../src/epub-progress.js';

test('uses spine index and displayed page while the CFI map is still being built', () => {
  const book = { spine: { length: 10 }, locations: { length: () => 0 } };
  assert.ok(Math.abs(getEpubProgress({ start: { index: 4, displayed: { page: 3, total: 10 } } }, book) - 0.42) < 1e-10);
});

test('uses the exact CFI percentage after epub.js has generated locations', () => {
  const book = { spine: { length: 10 }, locations: { length: () => 101, percentageFromCfi: cfi => cfi === 'exact-cfi' ? 0.637 : null } };
  assert.equal(getEpubProgress({ start: { index: 1, cfi: 'exact-cfi', displayed: { page: 1, total: 10 } } }, book), 0.637);
});

test('recognizes the beginning and end of the book', () => {
  const book = { spine: { length: 4 }, locations: { length: () => 0 } };
  assert.equal(getEpubProgress({ atStart: true, start: { index: 0 } }, book), 0);
  assert.equal(getEpubProgress({ atEnd: true, start: { index: 3 } }, book), 1);
});

test('clamps estimates and returns null when no reliable spine data exists', () => {
  assert.equal(getEpubProgress({ start: { index: 9, displayed: { page: 99, total: 2 } } }, { spine: { length: 4 } }), 1);
  assert.equal(getEpubProgress({ start: { index: 0 } }, null), null);
  assert.equal(getEpubProgress(null, { spine: { length: 1 } }), null);
});
