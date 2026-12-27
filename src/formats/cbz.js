import { $, toast } from '../reader/dom.js';
import { renderLibrary } from '../reader/panels.js';
import { persistState } from '../reader/session.js';
import { state } from '../reader/state.js';
import { coverThumbnail } from './book-content.js';

const MAX_CBZ_EXPANDED = 1_000_000_000;
const MAX_CBZ_PAGE = 100_000_000;

function imageMimeFromName(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return ({ jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', avif:'image/avif' })[ext] || 'application/octet-stream';
}

export async function openCbz(bytes, sequence) {
  const { default:JSZip } = await import('jszip');
  if (sequence !== state.openSequence) return;
  const zip = await JSZip.loadAsync(bytes);
  if (sequence !== state.openSequence) return;
  const files = Object.values(zip.files).filter(file =>
    !file.dir &&
    !file.name.split('/').some(part => part === '__MACOSX' || part.startsWith('.')) &&
    /\.(jpe?g|png|gif|webp|avif)$/i.test(file.name)
  );
  const names = new Intl.Collator(undefined, {numeric:true});
  files.sort((a,b) => names.compare(a.name, b.name));
  if (!files.length) throw new Error('В архиве комикса не найдены изображения');

  const totalBytes = files.reduce((sum, file) => sum + Number(file._data?.uncompressedSize || 0), 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_CBZ_EXPANDED) {
    throw new Error('Комикс слишком большой для безопасной распаковки (лимит 1 ГБ)');
  }

  const loads = state.cbzLoads;
  const loadPage = async (file, image, shell, index) => {
    if (sequence !== state.openSequence || shell.dataset.visible !== 'true' || image.dataset.loaded === 'true') return;
    if (loads.has(index)) return loads.get(index);
    let failed = false;
    const pending = (async () => {
      if (file._data?.uncompressedSize > MAX_CBZ_PAGE) throw new Error(`Страница ${index + 1} превышает лимит 100 МБ`);
      const rawBlob = await file.async('blob');
      if (sequence !== state.openSequence || shell.dataset.visible !== 'true' || !image.isConnected) return;
      if (rawBlob.size > MAX_CBZ_PAGE) throw new Error(`Страница ${index + 1} превышает лимит 100 МБ`);
      const mime = imageMimeFromName(file.name);
      const blob = /^image\/(?:jpeg|png|gif|webp|avif)$/i.test(rawBlob.type)
        ? rawBlob : new Blob([rawBlob], { type:mime });
      const url = URL.createObjectURL(blob);
      state.objectUrls.push(url);
      image.dataset.objectUrl = url;
      image.dataset.loaded = 'true';
      image.src = url;
      if (index === 0 && !state.current.coverDataUrl) {
        const cover = await coverThumbnail(blob);
        if (cover && sequence === state.openSequence && state.current) {
          state.current.coverDataUrl = cover;
          persistState();
          if (state.view === 'reader') renderLibrary();
        }
      }
    })().catch(error => {
      failed = true;
      if (sequence === state.openSequence) {
        console.error('CBZ page load failed', error);
        toast(error.message || 'Не удалось загрузить страницу комикса');
      }
    }).finally(() => {
      loads.delete(index);
      if (!failed && sequence === state.openSequence && shell.dataset.visible === 'true' && image.dataset.loaded !== 'true') {
        void loadPage(file, image, shell, index);
      }
    });
    loads.set(index, pending);
    return pending;
  };

  const unloadPage = image => {
    const url = image.dataset.objectUrl;
    if (url) {
      URL.revokeObjectURL(url);
      state.objectUrls = state.objectUrls.filter(item => item !== url);
      delete image.dataset.objectUrl;
    }
    image.removeAttribute('src');
    delete image.dataset.loaded;
  };

  const shells = [];
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < files.length; index += 1) {
    if (sequence !== state.openSequence) return;
    const shell = document.createElement('div');
    shell.className = 'comic-page-shell';
    shell.dataset.pageIndex = String(index);
    const image = document.createElement('img');
    image.className = 'comic-page';
    image.alt = `Страница ${index + 1}`;
    image.loading = 'lazy';
    image.decoding = 'async';
    // Keep the measured aspect ratio when an offscreen page is unloaded.
    image.addEventListener('load', () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      image.width = image.naturalWidth;
      image.height = image.naturalHeight;
      image.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight;
    }, {once:true});
    shell.appendChild(image);
    fragment.appendChild(shell);
    shells.push({ shell, image, file:files[index], index });
  }

  $('reader').append(fragment);
  state.comicPages = shells;
  // Measure only the saved page and the neighbours that can resize above
  // it. Start observers after restoration, so they cannot unload them early.
  const resume = state.current.cbzAnchor?.page;
  if (shells[resume - 1]) {
    const nearby = shells.slice(Math.max(0, resume - 4),resume + 1);
    await Promise.all(nearby.map(item => {
      item.shell.dataset.visible = 'true';
      item.image.loading = 'eager';
      return loadPage(item.file,item.image,item.shell,item.index);
    }));
    if (sequence !== state.openSequence) return;
  }
  const updateVisiblePages = () => {
    if (sequence !== state.openSequence) return;
    const viewportRect = $('reader-viewport').getBoundingClientRect();
    for (const item of shells) {
      const rect = item.shell.getBoundingClientRect();
      const visible = rect.bottom > viewportRect.top - 900 && rect.top < viewportRect.bottom + 900;
      item.shell.dataset.visible = visible ? 'true' : 'false';
      if (visible) void loadPage(item.file, item.image, item.shell, item.index);
      else unloadPage(item.image);
    }
  };

  if (typeof IntersectionObserver !== 'undefined') {
    state.cbzObserver = new IntersectionObserver(entries => {
      if (sequence !== state.openSequence) return;
      for (const entry of entries) {
        const item = shells[Number(entry.target.dataset.pageIndex)];
        if (!item) continue;
        item.shell.dataset.visible = entry.isIntersecting ? 'true' : 'false';
        if (entry.isIntersecting) void loadPage(item.file, item.image, item.shell, item.index);
        else unloadPage(item.image);
      }
    }, { root:$('reader-viewport'), rootMargin:'900px 0px' });

  } else {
    state.cbzScrollHandler = updateVisiblePages;
    $('reader-viewport').addEventListener('scroll', state.cbzScrollHandler, { passive:true });
  }

  state.currentToc = files.map((_, index) => ({ label: `Страница ${index + 1}`, index }));
  state.currentWordCount = 0;
}
