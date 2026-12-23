import test from 'node:test';
import assert from 'node:assert/strict';
import { indexTextMatches, literalPattern, pagedMatches } from '../src/search.js';

test('paged matches skip empty sections and address individual results by ordinal', () => {
  const hits = pagedMatches();
  hits.add('empty',0);
  hits.add('a',2);
  hits.add('b',1_000_000);
  hits.add('c',1);
  assert.equal(hits.length,1_000_003);
  assert.deepEqual(hits.at(1),{page:'a',ordinal:1});
  assert.deepEqual(hits.at(2),{page:'b',ordinal:0});
  assert.deepEqual(hits.at(1_000_001),{page:'b',ordinal:999_999});
  assert.deepEqual(hits.at(1_000_002),{page:'c',ordinal:0});
  assert.equal(hits.at(hits.length),undefined);
});

test('literal search escapes expression syntax and preserves Unicode case matching', () => {
  const pattern = literalPattern('ПрИвЕт [a+b]? (.*) $');
  assert.equal(pattern.test('привет [a+b]? (.*) $'), true);
  assert.equal(pattern.test('привет a '),false);
});

test('search resolves only the requested range across inline markup and respects block boundaries', t => {
  const old = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT:4 };
  t.after(() => { if (old) globalThis.NodeFilter = old; else delete globalThis.NodeFilter; });
  let ranges = 0;
  const nodes = [];
  function paragraph(...parts) {
    const parentElement = { closest:selector => selector.includes('hidden') ? null : parentElement };
    for (const data of parts) nodes.push({ data, length:data.length, parentElement });
  }
  paragraph('пере');
  paragraph('ход');
  paragraph('😺пере','ход','переход');
  paragraph('ПЕРЕХОД');
  const root = { ownerDocument:{
    createTreeWalker() {
      const cursor = nodes.values();
      return { nextNode:() => cursor.next().value };
    },
    createRange() {
      ranges++;
      return {
        setStart(node, offset) { this.start = [nodes.indexOf(node),offset]; },
        setEnd(node, offset) { this.end = [nodes.indexOf(node),offset]; }
      };
    }
  }};
  const pattern = literalPattern('переход');
  assert.equal(indexTextMatches(root,pattern,true),3);
  const hits = indexTextMatches(root,pattern);
  assert.equal(hits.length,3);
  assert.equal(ranges,0);
  const first = hits.at(0);
  assert.deepEqual(first.start,[2,2]);
  assert.deepEqual(first.end,[3,3]);
  assert.deepEqual(hits.at(1).start,[4,0]);
  assert.deepEqual(hits.at(2).end,[5,7]);
  assert.equal(hits.at(3),undefined);
  assert.equal(ranges,3);
});
