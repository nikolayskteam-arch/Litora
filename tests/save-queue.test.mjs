import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue } from '../src/save-queue.js';

test('one writer merges queued edits by ID and omits unchanged covers', async () => {
  const writes = [];
  let release;
  const queue = createSaveQueue(async payload => {
    writes.push(structuredClone(payload));
    if (writes.length === 1) await new Promise(resolve => { release = resolve; });
    return true;
  }, () => ({generation:1}));
  const book = {id:'book',progress:0,coverDataUrl:'image'};
  const first = queue.flush(book);
  await Promise.resolve();
  book.progress = .5;
  queue.flush(book);
  book.progress = 1;
  queue.flush(book);
  queue.flush({id:'other'});
  assert.equal(writes.length,1);
  release();
  await first;
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].books,[{id:'book',progress:1},{id:'other'}]);
});
test('failed edits survive retry, stale and deleted records never return', async () => {
  const writes = [];
  const queue = createSaveQueue(async payload => {writes.push(payload);return writes.length>1;},()=>({generation:1}));
  await assert.rejects(queue.flush({id:'a'}));
  await queue.flush({id:'b'});
  assert.deepEqual(writes[1].books.map(b=>b.id),['a','b']);
  queue.mark({id:'removed'});
  queue.forget('removed');
  await queue.flush();
  assert.equal(writes[2].books.length,0);
});
