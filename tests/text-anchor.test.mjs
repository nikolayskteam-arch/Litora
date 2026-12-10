import test from 'node:test';
import assert from 'node:assert/strict';
import { findAnchorMatch, normalizeAnchorText } from '../src/text-anchor.js';

test('normalizes visual line breaks and repeated whitespace with original offsets', () => {
  const source = 'first paragraph\\n\\nsecond\\tparagraph';
  const normalized = normalizeAnchorText(source);
  assert.equal(normalized.text, 'first paragraph second paragraph');
  const match = findAnchorMatch(source, 'paragraph\\n\\nsecond');
  assert.deepEqual(source.slice(match.start, match.end), 'paragraph\\n\\nsecond');
});

test('finds a quote spanning separate rendered blocks', () => {
  const source = 'Before sentence.\\nA quote in one paragraph\\ncontinues in the next.\\nAfter sentence.';
  const quote = 'A quote in one paragraph continues in the next.';
  const match = findAnchorMatch(source, quote);
  assert.ok(match);
  assert.equal(normalizeAnchorText(source.slice(match.start, match.end)).text, quote);
});

test('uses prefix and suffix context to disambiguate repeated quotes', () => {
  const source = 'alpha repeated quote omega\\nbeta repeated quote sigma';
  const match = findAnchorMatch(source, 'repeated quote', 'beta ', ' sigma');
  assert.equal(source.slice(match.start, match.end), 'repeated quote');
  assert.equal(match.start, source.indexOf('repeated quote', source.indexOf('repeated quote') + 1));
});

test('returns null when the quote is absent', () => {
  assert.equal(findAnchorMatch('some text', 'missing quote'), null);
});
