import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEpubPath, resolveEpubTocTarget, buildEpubToc, computeEpubContinuousTargetTop, computeEpubSectionProgressTarget, createLatestTaskQueue, isEpubContinuousFlow, isEpubPaginatedFlow, isEpubTargetStartVisible } from '../src/epub-navigation.js';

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
  const [firstResult, staleResult] = await Promise.all([first, stale]);
  await latest;
  assert.equal(firstResult, undefined);
  assert.deepEqual(staleResult, { superseded:true });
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


test('flattens the supplied EPUB 2 NCX shape without dropping nested chapters', () => {
  const volumeSizes = [37,30,33,27,34,38,34,37,32,37,35,33];
  const chapterFileIndex = chapter => chapter <= 6 ? Math.ceil(chapter / 2) : chapter - 3;
  const spine = Array.from({ length:407 }, (_, index) => `c${index + 1}.xhtml`);
  let nextChapter = 1;
  const toc = volumeSizes.map((size, volumeIndex) => {
    const firstChapter = nextChapter;
    const subitems = Array.from({ length:size }, (_, index) => {
      const chapter = firstChapter + index;
      return {
        id: `n${chapter}`,
        label: `Глава ${chapter}`,
        href: `c${chapterFileIndex(chapter)}.xhtml#chapter-${chapter}`,
        subitems: []
      };
    });
    nextChapter += size;
    return {
      id: `v${volumeIndex + 1}`,
      label: `Том ${volumeIndex + 1}`,
      href: `c${chapterFileIndex(firstChapter)}.xhtml#volume-${volumeIndex + 1}`,
      subitems
    };
  });
  const book = makeBook({ navPath:'toc.ncx', spine });
  const result = buildEpubToc(book, { toc });

  assert.equal(result.source, 'navigation');
  assert.equal(result.items.length, 419);
  assert.equal(result.items[0].label, 'Том 1');
  assert.equal(result.items[1].label.trim(), 'Глава 1');
  assert.equal(result.items.find(item => item.label.trim() === 'Глава 4').resource, 'c2.xhtml');
  assert.equal(result.items.find(item => item.label.trim() === 'Глава 407').resource, 'c404.xhtml');
});

test('falls back to spine entries when EPUB navigation is missing or empty', () => {
  const book = makeBook({ navPath:'toc.ncx', spine:['Text/part_1.xhtml','Text/part_2.xhtml'] });
  const result = buildEpubToc(book, { toc:[] });

  assert.equal(result.source, 'spine');
  assert.deepEqual(result.items.map(item => item.label), ['part 1','part 2']);
  assert.deepEqual(result.items.map(item => item.resource), ['Text/part_1.xhtml','Text/part_2.xhtml']);
});

test('keeps an explicit loading state separate from an empty EPUB TOC result', () => {
  const empty = buildEpubToc(makeBook({ spine:[] }), { toc:[] });
  assert.equal(empty.source, 'spine');
  assert.equal(empty.items.length, 0);
});

test('explicit rendition flow takes precedence over a stale manager pagination flag', () => {
  assert.equal(isEpubPaginatedFlow('paginated', false), true);
  assert.equal(isEpubContinuousFlow('paginated', false), false);
  assert.equal(isEpubPaginatedFlow('scrolled-continuous', true), false);
  assert.equal(isEpubContinuousFlow('scrolled-continuous', true), true);
  assert.equal(isEpubPaginatedFlow('', true), true);
  assert.equal(isEpubContinuousFlow('', false), true);
  assert.equal(isEpubPaginatedFlow('', undefined), false);
  assert.equal(isEpubContinuousFlow('', undefined), false);
});


test('accepts a visible short final chapter when the continuous viewport is already at the end', () => {
  assert.equal(isEpubTargetStartVisible({
    targetTop:600, targetBottom:800, viewportHeight:800, atEnd:true
  }), true);
});

test('does not accept a chapter start that is outside the visible viewport', () => {
  assert.equal(isEpubTargetStartVisible({
    targetTop:820, targetBottom:1020, viewportHeight:800, atEnd:true
  }), false);
  assert.equal(isEpubTargetStartVisible({
    targetTop:600, targetBottom:800, viewportHeight:800, atEnd:false
  }), false);
});

test('accepts an aligned chapter start without requiring the end position', () => {
  assert.equal(isEpubTargetStartVisible({
    targetTop:12, targetBottom:812, viewportHeight:800, atEnd:false
  }), true);
});

test('computes a vertical seek fraction within a long single-spine section', () => {
  assert.equal(computeEpubSectionProgressTarget({
    progress:0.8, scrollHeight:10000, clientHeight:800
  }), 7360);
  assert.equal(computeEpubSectionProgressTarget({
    progress:2, scrollHeight:100, clientHeight:800
  }), 0);
});

test('continuous progress is relative to the selected view and clamped at the final viewport',()=>{
  const geometry = {scrollHeight:12000, clientHeight:800, sectionTop:4000, sectionHeight:4000};
  assert.equal(computeEpubSectionProgressTarget({...geometry,progress:0}),4000);
  assert.equal(computeEpubSectionProgressTarget({...geometry,progress:.5}),6000);
  assert.equal(computeEpubSectionProgressTarget({...geometry,sectionTop:8000,progress:1}),11200);
});

test('repeated TOC lookups reuse the book spine index',()=>{
  const spine = Array.from({length:400},(_,i)=>'Text/c'+i+'.xhtml');
  const book = makeBook({spine});
  let calls = 0;
  book.resolve = href => { calls++; return 'OPS/'+href; };
  const nav = {toc:spine.map(href=>({href:'../'+href}))};
  for (let pass=0;pass<2;pass++) {
    assert.deepEqual(buildEpubToc(book,nav).items.map(item=>item.resource),spine);
  }
  assert.ok(calls<=5*spine.length);
});
