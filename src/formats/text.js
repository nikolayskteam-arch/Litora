import { loadMobi } from '../mobi.js';
import { $, escapeHtml } from '../reader/dom.js';
import { state } from '../reader/state.js';
import { decodeRtfSource } from '../rtf-bytes.js';
import { rtfToText } from '../rtf.js';
import { bookBuffer, decodeTextBytes } from '../text-decoding.js';
import { countWords, coverThumbnail } from './book-content.js';
import DOMPurify from 'dompurify';

function escapeTextToHtml(text) {
  return String(text).split(/\r?\n\s*\r?\n/).map(p => `<p>${escapeHtml(p.trim()).replace(/\r?\n/g,'<br>')}</p>`).join('');
}

function fb2Title(element) {
  if (!element) return '';
  const parts = [...element.children].filter(child => child.localName === 'p');
  return parts.length ? parts.map(part => part.textContent.trim()).filter(Boolean).join(' ')
    : element.textContent.trim();
}

function fb2NodeToHtml(node, images) {
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) return escapeHtml(node.nodeValue);
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const name = node.localName.toLowerCase();
  if (name === 'binary') return '';
  if (name === 'image') {
    const href = node.getAttributeNS('http://www.w3.org/1999/xlink','href') || node.getAttribute('l:href') || node.getAttribute('href') || '';
    const data = images[href.replace(/^#/,'')];
    return data ? `<img src="${escapeHtml(data)}" alt="Иллюстрация">` : '';
  }
  const tags = {section:'section',title:'h3',subtitle:'h4',p:'p',emphasis:'em',strong:'strong',strikethrough:'s',sub:'sub',sup:'sup',epigraph:'blockquote',cite:'blockquote',poem:'div',stanza:'div',v:'p','text-author':'p',a:'span'};
  const id = node.getAttribute('id');
  const anchor = id ? ` id="fb2-${escapeHtml(id)}"` : '';
  const href = name === 'a' && (node.getAttributeNS('http://www.w3.org/1999/xlink','href') || node.getAttribute('href'));
  const tag = href?.startsWith?.('#') ? 'a' : tags[name] || 'div';
  const link = tag === 'a' ? ` href="#fb2-${escapeHtml(href.slice(1))}"` : '';
  const inner = Array.from(node.childNodes).map(n => fb2NodeToHtml(n,images)).join('');
  if (name === 'empty-line') return '<br>';
  const cls = name === 'v' ? ' class="poem-line"' : '';
  return `<${tag}${cls}${anchor}${link}>${inner}</${tag}>`;
}

function parseFb2(bytes) {
  const text = decodeTextBytes(bytes);
  const doc = new DOMParser().parseFromString(text,'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Некорректный XML в FB2');
  const images = Object.create(null);
  for (const bin of doc.getElementsByTagNameNS('*', 'binary')) {
    const id = bin.getAttribute('id');
    const mime = bin.getAttribute('content-type') || 'image/jpeg';
    const data = (bin.textContent || '').replace(/\s/g, '');
    if (id && /^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(mime) && /^[a-z0-9+/]+=*$/i.test(data)) {
      images[id] = `data:${mime.replace(/^image\/jpg$/i, 'image/jpeg')};base64,${data}`;
    }
  }
  const chapters = [];
  function addSection(section, fallbackTitle) {
    const titleEl = Array.from(section.children).find(el => el.localName === 'title');
    const title = fb2Title(titleEl) || fallbackTitle;
    const content = [...section.childNodes].filter(n => n !== titleEl);
    const html = content.map(n => fb2NodeToHtml(n, images)).join('');
    if (html.trim() || titleEl) chapters.push({ title, html, id: section.getAttribute('id') });
  }
  for (const body of doc.getElementsByTagNameNS('*', 'body')) {
    const parts = [...body.children];
    let preamble = [];
    function addPreamble() {
      if (preamble.length) {
        chapters.push({ title: body.getAttribute('name') || 'Вступление', html: preamble.map(n => fb2NodeToHtml(n, images)).join('') });
        preamble = [];
      }
    }
    for (const part of parts) {
      if (part.localName === 'section') { addPreamble(); addSection(part, `Глава ${chapters.length + 1}`); }
      else preamble.push(part);
    }
    addPreamble();
  }
  const info = doc.getElementsByTagNameNS('*', 'title-info')[0];
  const title = info?.getElementsByTagNameNS('*','book-title')[0]?.textContent?.trim();
  const authorParts = [...(info?.getElementsByTagNameNS('*','author') || [])].map(a =>
    ['first-name','middle-name','last-name'].map(tag => a.getElementsByTagNameNS('*',tag)[0]?.textContent?.trim()).filter(Boolean).join(' ')
    || a.getElementsByTagNameNS('*','nickname')[0]?.textContent?.trim()).filter(Boolean);
  const coverImage = info?.getElementsByTagNameNS('*','coverpage')[0]?.getElementsByTagNameNS('*','image')[0];
  const coverHref = coverImage?.getAttributeNS('http://www.w3.org/1999/xlink','href') || coverImage?.getAttribute('href') || '';
  const cover = images[coverHref.replace(/^#/,'')] || '';
  return { chapters, title, author: authorParts.join(', '), cover };
}

async function readText(bytes) { return decodeTextBytes(bytes); }

function makeChapter(title, html) {
  const section = document.createElement('section');
  section.className = 'chapter';
  const heading = document.createElement('h2');
  heading.className = 'chapter-heading';
  heading.textContent = title || '';
  section.appendChild(heading);
  const content = document.createElement('div');
  content.className = 'chapter-content';
  content.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS:['style','form','input','button','textarea','select','iframe','video','audio','svg','math','link','meta','base'], FORBID_ATTR:['style'], USE_PROFILES:{ html:true } });
  section.appendChild(content);
  for (const a of content.querySelectorAll('a[href]')) {
    if (/^https?:\/\//i.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  }
  $('reader').appendChild(section);
  return section;
}

export async function openTextBook(bytes, bookRecord, sequence) {
  const format = bookRecord.format;
  if (format === 'mobi') {
    state.mobiController = new AbortController();
    const parsed = await loadMobi(bytes, state.mobiController.signal);
    if (sequence !== state.openSequence) return;
    if (parsed.title) bookRecord.title = parsed.title;
    if (parsed.author) bookRecord.author = parsed.author;
    if (!bookRecord.coverDataUrl && /^image\/(png|jpeg|gif|webp|avif)$/i.test(parsed.cover?.type)) {
      try { bookRecord.coverDataUrl = await coverThumbnail(parsed.cover); }
      catch { /* A missing cover does not affect the text. */ }
    }
    if (sequence !== state.openSequence) return;
    const images = parsed.images.map(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      state.objectUrls.push(url);
      return url;
    });
    for (const part of parsed.chapters) {
      const section = makeChapter('', part.html);
      section.querySelector('.chapter-heading').remove();
      for (const image of section.querySelectorAll('img[data-illustration]')) {
        const src = images[Number(image.dataset.illustration)];
        if (src) image.src = src;
        else image.remove();
      }
      if (!section.textContent.trim() && !section.querySelector('img')) { section.remove(); continue; }
      const headings = [...section.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h => h.textContent.trim());
      if (headings.length) {
        for (const element of headings) state.currentToc.push({label:element.textContent.trim(), element});
      } else {
        const label = part.label || section.textContent.trim().split(/\n/)[0].slice(0,70) || 'Иллюстрация';
        state.currentToc.push({label, element:section});
      }
    }
    if (!state.currentToc.length) throw new Error('В MOBI не найдено содержимое');
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'fb2') {
    const parsed = parseFb2(bytes);
    if (!parsed.chapters.length) throw new Error('В FB2 не найден текст книги');
    if (parsed.title) bookRecord.title = parsed.title;
    if (parsed.author) bookRecord.author = parsed.author;
    if (!bookRecord.coverDataUrl && parsed.cover && parsed.cover.length <= 2_000_000 && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(parsed.cover)) bookRecord.coverDataUrl = parsed.cover;
    for (const ch of parsed.chapters) {
      const section = makeChapter(ch.title, ch.html);
      if (ch.id) section.id = 'fb2-' + ch.id;
      for (const heading of section.querySelectorAll('.chapter-heading, section > h3')) {
        state.currentToc.push({ label: fb2Title(heading), element: heading });
      }
    }
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'txt') {
    const text = await readText(bytes);
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,escapeTextToHtml(text));
    state.currentToc = [...$('reader').querySelectorAll('.chapter-content p')]
      .filter(p => !p.querySelector('br') && p.textContent.length <= 110 &&
        /^(?:(?:глава|часть|книга)\s+(?:\d+|[ivxlcdm]+)(?:$|[. :—–-])|(?:пролог|эпилог)$)/iu.test(p.textContent.trim()))
      .map(element => ({label:element.textContent.trim(),element}));
    if (state.currentToc.length < 2) state.currentToc = [{label:'Весь текст',index:0}];
    state.currentWordCount = countWords(text);
  } else if (format === 'md' || format === 'markdown') {
    const { marked } = await import('marked');
    if (sequence !== state.openSequence) return;
    const html = await marked.parse(decodeTextBytes(bytes));
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,html);
    state.currentToc = [{label:'Весь документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'docx') {
    const { default:mammoth } = await import('mammoth/mammoth.browser');
    if (sequence !== state.openSequence) return;
    const result = await mammoth.convertToHtml({ arrayBuffer:bookBuffer(bytes) });
    if (sequence !== state.openSequence) return;
    makeChapter(bookRecord.title || bookRecord.name,result.value);
    state.currentToc = [{label:'Документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'html' || format === 'htm') {
    const text = await readText(bytes);
    if (sequence !== state.openSequence) return;
    const parsed = new DOMParser().parseFromString(text,'text/html');
    makeChapter(parsed.title || bookRecord.title || bookRecord.name,parsed.body.innerHTML);
    state.currentToc = [{label:parsed.title || 'Документ',index:0}];
    state.currentWordCount = countWords($('reader').innerText);
  } else if (format === 'rtf') {
    const plain = rtfToText(decodeRtfSource(bytes));
    makeChapter(bookRecord.title || bookRecord.name,escapeTextToHtml(plain));
    state.currentToc = [{label:'Документ',index:0}];
    state.currentWordCount = countWords(plain);
  } else {
    throw new Error(`Формат ${format.toUpperCase()} пока не поддерживается внутри читалки`);
  }
  if (['md','markdown','docx','html','htm'].includes(format)) {
    const headings = [...$('reader').querySelectorAll('.chapter-content :is(h1,h2,h3,h4,h5,h6)')];
    const toc = headings.map(element => ({label:element.textContent.trim(),element})).filter(item => item.label);
    if (toc.length) state.currentToc = toc;
  }
}
