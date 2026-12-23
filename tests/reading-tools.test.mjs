import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, readingSummary, recordReading } from '../src/reading-stats.js';
import { createJumpHistory } from '../src/jump-history.js';
import { resolveEpubLink } from '../src/epub-navigation.js';
import { cleanBook } from '../storage-utils.cjs';

test('midnight splits the actual session, not the legacy total',()=>{
  const midnight = new Date(2027,0,1).getTime();
  const book = {author:'А',readingSeconds:3600,status:'finished'};
  assert.equal(recordReading(book,midnight-19000,midnight+21000),40);
  assert.deepEqual(book.readingDays,{'2026-12-31':19,'2027-01-01':21});
  const other = {author:'А',title:'Вторая'};
  assert.equal(recordReading(other,midnight,midnight+1200000),60);
  assert.equal(recordReading(other,midnight,midnight-3000),0);
  const summary = readingSummary([book,other]);
  assert.equal(summary.total,3700);
  assert.deepEqual(summary.authors,[['А',3700]]);
  assert.equal(summary.finished,1);
  assert.equal(summary.best[0],dayKey(new Date(midnight)));
  assert.equal(summary.best[1].seconds,81);
  assert.equal(summary.best[1].titles.length,2);
});

test('reject invalid imported dates, durations and impossible leap days',()=>{
  const book = cleanBook({id:'valid-id',file:'story.txt',readingDays:{
    '2024-02-29':400,'2025-02-29':20,'2025-02-28':-200,'2025-01-01':'300','bad':8
  }});
  assert.deepEqual(book.readingDays,{'2024-02-29':400});
  assert.equal(book.readingSeconds,400);
});

test('jump history tracks departure after scrolling, branches and ignores failed restores',async()=>{
  let location = 'A', flags, allowed=true;
  const history = createJumpHistory(()=>location,p=>{ if (allowed) location=p; return allowed; },(...v)=>flags=v);
  history.record(location);
  location='B+25';
  allowed=false;
  await history.go();
  assert.deepEqual(flags,[true,false]);
  allowed=true;
  await history.go();
  assert.equal(location,'A');
  await history.go(true);
  assert.equal(location,'B+25');
  await history.go();
  history.record(location);
  assert.deepEqual(flags,[true,false]);
  history.clear();
  assert.deepEqual(flags,[false,false]);
});

test('switching books while restoring an EPUB does not leak old history',async()=>{
  let resolve, flags;
  const history = createJumpHistory(()=>({}),()=>new Promise(r=>resolve=r),(...v)=>flags=v);
  history.record({});
  const pending = history.go();
  history.clear();
  resolve(true);
  await pending;
  assert.deepEqual(flags,[false,false]);
});

test('resolve nested EPUB notes relative to the source chapter',()=>{
  const section = {href:'text/ch1.xhtml'};
  const book = {spine:{spineItems:[section,{href:'notes/n.xhtml'},{href:'text/notes/n.xhtml'}]},
    resolve:path=>'/OPS/'+path};
  assert.equal(resolveEpubLink(book,section,'../notes/n.xhtml#one'),'notes/n.xhtml#one');
  assert.equal(resolveEpubLink(book,section,'#top'),'text/ch1.xhtml#top');
  assert.equal(resolveEpubLink(book,section,'https://example.org/'),null);
});
