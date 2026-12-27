import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { displayEpub, displayEpubPositionNow } from '../src/formats/epub-display.js';
import { findEpubAnchor } from '../src/formats/epub-layout.js';

test('a failed EPUB display releases its listener and allows the next chapter to open', async () => {
  const rendition = new EventEmitter();
  rendition.display = () => {
    rendition.emit('displayerror', new Error('Missing chapter'));
    return new Promise(() => {});
  };
  await assert.rejects(displayEpub(rendition, 'missing.xhtml'), /Missing chapter/);
  assert.equal(rendition.listenerCount('displayerror'), 0);

  rendition.display = async target => target;
  assert.equal(await displayEpub(rendition, 'next.xhtml'), 'next.xhtml');
  assert.equal(rendition.listenerCount('displayerror'), 0);
});

test('a superseded EPUB jump does not use a range from the previous book', async () => {
  const rendition = new EventEmitter();
  let active = true;
  rendition.book = { spine: { get: () => null } };
  rendition.display = async () => { active = false; };
  rendition.getRange = () => assert.fail('stale range lookup');
  const result = await displayEpubPositionNow(rendition, 'epubcfi(/6/2)', () => active);
  assert.equal(result, undefined);
  assert.equal(rendition.listenerCount('displayerror'), 0);
});

test('EPUB links decode fragments and prefer an exact ID over a named anchor', () => {
  const heading = {}, note = {};
  const doc = {
    getElementById: id => id === 'Глава 1' ? heading : null,
    getElementsByName: name => ['Глава 1', 'note-1'].includes(name) ? [note] : []
  };
  assert.equal(findEpubAnchor(doc, encodeURIComponent('Глава 1')), heading);
  assert.equal(findEpubAnchor(doc, 'note-1'), note);
  assert.equal(findEpubAnchor(doc, 'missing'), null);
});
