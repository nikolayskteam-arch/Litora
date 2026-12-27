import test from 'node:test';
import assert from 'node:assert/strict';
import { columnLayout } from '../src/reader/columns.js';

test('a chapter in the second column leads the spread and a page turn advances both columns', () => {
  const reader = {clientWidth:1628,scrollLeft:0};
  const layout = columnLayout(reader,{columnWidth:'520px',columnGap:'110px'});
  reader.scrollLeft = layout.start(55 + 101 * 814);
  assert.equal(reader.scrollLeft, 101 * 814);
  assert.equal(layout.turn(1), 103 * 814);
  assert.equal(layout.turn(-1), 99 * 814);
});

test('fractional column boundaries survive device pixel rounding in either direction', () => {
  const reader = {clientWidth:1898,scrollLeft:0};
  const layout = columnLayout(reader,{columnWidth:'520px',columnGap:'110px'});
  for (const column of [1,2,100,302]) {
    const start = column * reader.clientWidth / 3;
    reader.scrollLeft = Math.round(layout.start(start + 55));
    assert.equal(reader.scrollLeft, Math.round(start));
    for (const direction of [-1,1]) {
      assert.equal(Math.round(layout.turn(direction)), reader.scrollLeft + direction * reader.clientWidth);
    }
  }
});

test('one column retains the full width and an interrupted turn snaps to the next boundary', () => {
  const reader = {clientWidth:988,scrollLeft:1240};
  const layout = columnLayout(reader,{columnWidth:'820px',columnGap:'110px'});
  assert.equal(layout.start(2031),1976);
  assert.equal(layout.turn(1),1976);
  assert.equal(layout.turn(-1),988);
});
