import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEpubPath, resolveEpubTocTarget, computeEpubContinuousTargetTop, createLatestTaskQueue } from '../src/epub-navigation.js';

function makeBook({ navPath = 'nav/nav.xhtml', spine = ['Text/chapter-1.xhtml', 'Text/chapter-2.xhtml'] } = {}) {
  const root = 'OEBPS/';
  return {
    packaging: { navPath },
    resolve(href) {
      const value = String(href || '').replace(/^\//, '');
      if (value.startsWith(root)) return value;
      return `${root}${value}`;
    },
    spine: {
      spineItems: spine.map(href => ({ href })),
      get() { return undefined; }
    }
  };
}

test('normalizes dot segments, backslashes, query and fragment', () => {
  assert.equal(normalizeEpubPath('OEBPS\\Text\\..\\Text\\chapter%201.xhtml?x=1#p2'), 'OEBPS/Text/chapter 1.xhtml');
});

test('resolves links relative to a nested NAV document', () => {
  const book = makeBook({ navPath: 'nav/sub/nav.xhtml' });
  book.resolve = href => {
    const value = String(href || '').replace(/^\//, '');
    return value.startsWith('OEBPS/') ? value : `OEBPS/${value}`;
  };
  assert.equal(resolveEpubTocTarget(book, '../../Text/chapter-1.xhtml#chapter-start'), 'Text/chapter-1.xhtml#chapter-start');
});

test('resolves a path already rooted at the package directory', () => {
  const book = makeBook();
  assert.equal(resolveEpubTocTarget(book, 'Text/chapter-2.xhtml#p4'), 'Text/chapter-2.xhtml#p4');
});

test('resolves fragment-only links against the current chapter', () => {
  const book = makeBook();
  assert.equal(resolveEpubTocTarget(book, '#footnote-2', 'Text/chapter-1.xhtml'), 'Text/chapter-1.xhtml#footnote-2');
});

test('preserves EPUB CFI navigation targets', () => {
  const cfi = 'epubcfi(/6/4[chap01]!/4/2/1:0)';
  assert.equal(resolveEpubTocTarget(makeBook(), cfi), cfi);
});

test('rejects external links and ambiguous suffix matches', () => {
  assert.equal(resolveEpubTocTarget(makeBook(), 'https://example.com/chapter.xhtml'), null);
  const book = makeBook({ spine: ['Text/a/chapter.xhtml', 'Text/b/chapter.xhtml'] });
  assert.equal(resolveEpubTocTarget(book, 'chapter.xhtml'), null);
});

test('handles epub.js returning a doubly prefixed NAV path', () => {
  const book = makeBook({ navPath:'OEBPS/nav/nav.xhtml' });
  assert.equal(resolveEpubTocTarget(book, '../Text/chapter-1.xhtml'), 'Text/chapter-1.xhtml');
});


test('resolves EPUB 2 NCX links beside an OPF in a nested package directory', () => {
  const spine = ['ch1-1.xhtml', 'ch1-2.xhtml', 'ch1-404.xhtml'];
  const book = {
    packaging: { ncxPath: 'toc.ncx' },
    resolve(href) {
      const parts = [];
      for (const part of `OPS/${String(href || '')}`.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
      return parts.join('/');
    },
    spine: {
      spineItems: spine.map(href => ({ href })),
      get(target) {
        const path = String(target || '').split('#')[0];
        return this.spineItems.find(section => section.href === path) || null;
      }
    }
  };
  assert.equal(resolveEpubTocTarget(book, 'ch1-1.xhtml#id1'), 'ch1-1.xhtml#id1');
  assert.equal(resolveEpubTocTarget(book, 'ch1-2.xhtml#id3'), 'ch1-2.xhtml#id3');
  assert.equal(resolveEpubTocTarget(book, 'ch1-404.xhtml#id419'), 'ch1-404.xhtml#id419');
});

test('computes absolute continuous-scroll position including the iframe offset', () => {
  assert.equal(computeEpubContinuousTargetTop({
    scrollTop: 900, containerTop: 120, iframeTop: 360, targetTop: 240, margin: 18
  }), 1362);
});

test('clamps a target above the start of the book to zero', () => {
  assert.equal(computeEpubContinuousTargetTop({
    scrollTop: 0, containerTop: 100, iframeTop: 80, targetTop: 5, margin: 18
  }), 0);
});


test('serializes TOC navigation and drops stale queued clicks', async () => {
  const queue = createLatestTaskQueue();
  const calls = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });

  const first = queue.enqueue(async isCurrent => {
    calls.push('first-start');
    await firstGate;
    if (!isCurrent()) return;
    calls.push('first-finish');
  });
  await new Promise(resolve => setImmediate(resolve));

  const stale = queue.enqueue(async () => { calls.push('stale'); });
  const latest = queue.enqueue(async isCurrent => {
    assert.equal(isCurrent(), true);
    calls.push('latest');
  });

  releaseFirst();
  await Promise.all([first, stale, latest]);
  assert.deepEqual(calls, ['first-start', 'latest']);
});

test('invalidating the queue prevents an in-flight chapter jump from applying stale state', async () => {
  const queue = createLatestTaskQueue();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let applied = false;
  const pending = queue.enqueue(async isCurrent => {
    await gate;
    if (isCurrent()) applied = true;
  });
  await new Promise(resolve => setImmediate(resolve));
  queue.invalidate();
  release();
  await pending;
  assert.equal(applied, false);
});
