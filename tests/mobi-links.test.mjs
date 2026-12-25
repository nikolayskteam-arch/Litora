import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMobiLinks} from '../src/mobi-links.js';

test('legacy MOBI resolves byte positions after Cyrillic and surrogate pairs across chapters',()=>{
  const header='<html><body>', split='<mbp:pagebreak/>';
  const before='Текст 📖';
  const first='<p>Глава</p><a filepos="0000000000">Сноска</a>';
  const second=before+'<p>Примечание</p>';
  const target=Buffer.byteLength(header+first+split+before);
  const end=Buffer.byteLength(header+first);
  const textLength=Buffer.byteLength(header+first+split+second+'</body></html>');
  const spine=[
    {text:first.replace('0000000000',String(target).padStart(10,'0')),start:0,end,size:end},
    {text:second,start:end,size:textLength-end-split.length}
  ];
  prepareMobiLinks(spine,{textLength,utf8:true,bodyStart:()=>header.length});
  assert.ok(spine[0].text.includes('href="#litora-pos-'+target+'"'));
  assert.ok(spine[1].text.startsWith(before+'<span id="litora-pos-'+target+'"></span>'));
});

test('single byte MOBI resolves repeated links once and ignores out-of-bounds and in-tag targets',()=>{
  const text='<p>café</p><p>X</p><a filepos=11>1</a><a filepos="0011">2</a><a filepos=2>3</a><a filepos=900>4</a>';
  const spine=[{text,start:0,size:text.length}];
  prepareMobiLinks(spine,{textLength:text.length,utf8:false,bodyStart:()=>0});
  assert.equal(spine[0].text.match(/id="litora-pos-11"/g)?.length,1);
  assert.equal(spine[0].text.match(/href="#litora-pos-11"/g)?.length,2);
  assert.doesNotMatch(spine[0].text,/litora-pos-(2|900)"/);
});
