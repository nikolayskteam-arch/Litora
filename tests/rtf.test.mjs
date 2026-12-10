import test from 'node:test';
import assert from 'node:assert/strict';
import { rtfToText } from '../src/rtf.js';

test('converts paragraphs, tabs and escaped braces', () => {
  assert.equal(rtfToText(String.raw`{\rtf1 Hello\par world\tab! \{ok\}}`), 'Hello\n\nworld\t! {ok}');
});

test('skips font tables and other metadata groups', () => {
  assert.equal(rtfToText(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}Visible text}`), 'Visible text');
});

test('decodes Windows-1251 hex escapes and Unicode controls', () => {
  assert.equal(rtfToText(String.raw`{\rtf1\ansi\ansicpg1251 \'cf\'f0\'e8\'e2\'e5\'f2 \u1055?}`), 'Привет П');
});

test('decodes consecutive UTF-8 byte escapes as a sequence', () => {
  assert.equal(rtfToText(String.raw`{\rtf1\ansi\ansicpg65001 \'d0\'9f\'d1\'80}`), 'Пр');
});

test('ignores source wrapping and skips field instructions but keeps displayed text', () => {
  assert.equal(rtfToText('{\\rtf1\r\nHello\r\n{\\field{\\fldinst INSTRUCTION}{\\fldrslt  world}}}'), 'Hello world');
});

test('decodes unescaped source bytes according to the RTF header', async () => {
  const { decodeRtfSource } = await import('../src/rtf-bytes.js');
  const bytes = Buffer.concat([Buffer.from('{\\rtf1\\ansi\\ansicpg1252 caf'), Buffer.from([233, 125])]);
  assert.equal(rtfToText(decodeRtfSource(bytes)), 'café');
});
