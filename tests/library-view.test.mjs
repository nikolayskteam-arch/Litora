import test from 'node:test';
import assert from 'node:assert/strict';
import { selectBooks, facets, catalogPercent, PAGE_SIZE } from '../src/library-view.js';

const books = [
  { id:'b', title:'Ветер 2', name:'b.markdown', format:'markdown', author:'Лев', lastRead:500, addedAt:1, collection:' Романы ', favorite:true, status:'reading' },
  { id:'c', title:'Ветер 10', name:'c.md', format:'md', author:'Анна', addedAt:2, collection:'Романы', status:'finished' },
  { id:'a', title:'Ветер 2', name:'Три.htm', format:'htm', author:'Анна', addedAt:20, collection:'  ', favorite:true }
];
const ids = filters => selectBooks(books,filters).map(book=>book.id).join('');

test('title, author and file search are case insensitive and independent',()=>{
  assert.equal(ids({query:'  вЕтЕР '}),'bac');
  assert.equal(ids({query:'АННА'}),'ac');
  assert.equal(ids({query:'три.HTM'}),'a');
  assert.equal(ids({query:'2 Лев'}),'');
});

test('combine status, collection, favorites and normalized extensions',()=>{
  assert.equal(ids({collection:'Романы',format:'md',favorite:true,status:'reading'}),'b');
  assert.equal(ids({collection:'',status:'unread',format:'html'}),'a');
  assert.equal(ids({status:'finished',favorite:true}),'');
  assert.equal(ids({format:'md'}),'bc');
  assert.deepEqual(facets(books),{
    counts:{unread:1,reading:1,finished:1,favorite:2},
    collections:[['Романы',2],['',1]],formats:['html','md']
  });
});

test('four deterministic sorts keep source order and book identity intact',()=>{
  assert.equal(ids({sort:'title'}),'abc');
  assert.equal(ids({sort:'author'}),'acb');
  assert.equal(ids({sort:'added'}),'acb');
  assert.equal(ids({sort:'recent'}),'bac');
  assert.equal(books.map(b=>b.id).join(''),'bca');
  assert.equal(selectBooks(books)[0],books[0]);
});

test('filter the entire library before paging, with safe empty and progress defaults',()=>{
  assert.equal(PAGE_SIZE,48);
  const items = Array.from({length:1000},(_,i)=>({id:String(i),title:'#'+i,format:'txt'}));
  assert.deepEqual(selectBooks(items,{query:'#999'}),[items[999]]);
  assert.deepEqual(selectBooks([]),[]);
  assert.deepEqual([.745,0,1.1,-.3,NaN,undefined].map(catalogPercent),[75,0,100,0,0,0]);
});
