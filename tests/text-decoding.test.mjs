import test from 'node:test';
import assert from 'node:assert/strict';
import { bookBuffer, decodeTextBytes } from '../src/text-decoding.js';

test('decodes UTF-8 text', () => {
  assert.equal(decodeTextBytes(new TextEncoder().encode('Привет')), 'Привет');
});

test('falls back to Windows-1251 for legacy Russian text', () => {
  assert.equal(decodeTextBytes(Uint8Array.from([0xcf,0xf0,0xe8,0xe2,0xe5,0xf2])), 'Привет');
});

test('detects UTF-16 little-endian and big-endian BOMs', () => {
  assert.equal(decodeTextBytes(Uint8Array.from([0xff,0xfe,0x1f,0x04,0x40,0x04])), 'Пр');
  assert.equal(decodeTextBytes(Uint8Array.from([0xfe,0xff,0x04,0x1f,0x04,0x40])), 'Пр');
});

test('book buffer reuses an owned allocation and isolates subarray bytes before transfer', () => {
  const all = new Uint8Array([99, 1, 2, 3, 98]);
  assert.equal(bookBuffer(all), all.buffer);
  const subset = bookBuffer(all.subarray(1,4));
  const owned = structuredClone(subset,{transfer:[subset]});
  assert.deepEqual([...new Uint8Array(owned)], [1,2,3]);
  assert.deepEqual([...all], [99,1,2,3,98]);
});
