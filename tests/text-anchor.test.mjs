import test from 'node:test';
import assert from 'node:assert/strict';
import { findAnchorMatch, normalizeAnchorText, findLegacyPdfSpan } from '../src/text-anchor.js';

test('normalizes visual line breaks and repeated whitespace with original offsets', () => {
  const source = 'first paragraph\n\nsecond\tparagraph';
  const normalized = normalizeAnchorText(source);
  assert.equal(normalized.text, 'first paragraph second paragraph');
  const match = findAnchorMatch(source, 'paragraph\n\nsecond');
  assert.deepEqual(source.slice(match.start, match.end), 'paragraph\n\nsecond');
});

test('finds a quote spanning separate rendered blocks', () => {
  const source = 'Before sentence.\nA quote in one paragraph\ncontinues in the next.\nAfter sentence.';
  const quote = 'A quote in one paragraph continues in the next.';
  const match = findAnchorMatch(source, quote);
  assert.ok(match);
  assert.equal(normalizeAnchorText(source.slice(match.start, match.end)).text, quote);
});

test('uses prefix and suffix context to disambiguate repeated quotes', () => {
  const source = 'alpha repeated quote omega\nbeta repeated quote sigma';
  const match = findAnchorMatch(source, 'repeated quote', 'beta ', ' sigma');
  assert.equal(source.slice(match.start, match.end), 'repeated quote');
  assert.equal(match.start, source.indexOf('repeated quote', source.indexOf('repeated quote') + 1));
});

test('returns null when the quote is absent', () => {
  assert.equal(findAnchorMatch('some text', 'missing quote'), null);
});

test('legacy PDF marks require a unique page boundary and stop when cancelled', async () => {
  const find = (texts,active = ()=>true) => findLegacyPdfSpan('end\nstart',
    texts.map((text,index)=>({number:index+1,text})), async entry=>entry.text, active);
  const pages = ['long text end','start and more'];
  assert.deepEqual(await find(pages),{page:1,endPage:2,left:'end',right:'start'});
  assert.equal(await find([...pages,...pages]),null);
  assert.equal(await find(['end start','more']),null);
  let current = true;
  assert.equal(await findLegacyPdfSpan('end\nstart',[{number:1},{number:2}],async entry=>{
    if (entry.number===2) current=false;
    return pages[entry.number-1];
  },()=>current),null);
});
