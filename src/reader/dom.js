import { icon } from '../icons.js';

const controls = new Map([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
export const $ = id => controls.get(id) || controls.get('side-panel').querySelector('#' + CSS.escape(id));

export function toast(message, success=false) {
  const el = $('toast');
  el.textContent = message;
  if (success) el.prepend(icon('check'));
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

export function formatLabel(format) { return ({epub:'EPUB',fb2:'FB2',txt:'TXT',pdf:'PDF',cbz:'CBZ',docx:'DOCX',rtf:'RTF',md:'MD',markdown:'MD',html:'HTML',htm:'HTML'}[format] || String(format || '').toUpperCase()); }
