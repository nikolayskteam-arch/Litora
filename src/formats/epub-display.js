import {
  computeEpubContinuousTargetTop, isEpubContinuousFlow, isEpubTargetStartVisible,
  resolveEpubTocTarget
} from '../epub-navigation.js';
import {
  clearEpubManagerTrim, delay, findEpubAnchor, getEpubSectionView, isEpubSectionViewAttached,
  protectEpubSectionFromManagerCleanup, scrollEpubAnchor, scrollEpubManagerTo, scrollEpubRange,
  waitForEpubAnchorLayout, waitForEpubLayout, waitForEpubManagerQueue, waitForEpubRangeLayout,
  waitForEpubSectionView
} from './epub-layout.js';

export function displayEpub(rendition, target) {
  // epub.js reports section failures via an event and can leave display() pending.
  let fail, timer;
  const error = new Promise((_, reject) => {
    fail = err => reject(err instanceof Error ? err : new Error('Не удалось отобразить главу EPUB'));
    rendition.on('displayerror', fail);
    timer = setTimeout(fail, 45000);
  });
  return Promise.race([Promise.resolve().then(() => rendition.display(target)), error])
    .finally(() => { clearTimeout(timer); rendition.off('displayerror', fail); });
}

export async function displayEpubPositionNow(rendition, cfi, isCurrent = () => true, options = {}) {
  const book = rendition.book;
  const manager = rendition.manager;
  const flow = rendition.settings?.flow || manager?.settings?.flow;
  const section = cfi && book.spine.get(cfi);
  if (!section || !isEpubContinuousFlow(flow, manager?.isPaginated)) {
    await displayEpub(rendition, cfi || undefined);
    if (!isCurrent()) return undefined;
    await waitForEpubLayout();
    if (!isCurrent()) return undefined;
    return cfi ? rendition.getRange(cfi) : null;
  }
  // When the spine view is already present, do not call rendition.display():
  // epub.js 0.3.93 first scrolls an existing view to its section start and only
  // then applies the CFI offset. Scroll directly to the saved range instead.
  let view = getEpubSectionView(manager, section);
  if (!view) {
    // For a new view, pass the CFI itself so epub.js positions it before the
    // iframe is shown rather than visibly opening at the top of the section.
    await displayEpub(rendition, cfi);
    if (!isCurrent()) return undefined;
  }
  await waitForEpubManagerQueue(manager, isCurrent);
  if (!isCurrent()) return undefined;
  view = await waitForEpubSectionView(manager, section, isCurrent);
  if (!view || !isCurrent()) return undefined;
  await waitForEpubLayout();
  if (!isCurrent()) return undefined;

  let range = null;
  const rangeDeadline = Date.now() + 5000;
  while (!range && Date.now() < rangeDeadline && isCurrent()) {
    try { range = view.contents?.range(cfi) || null; } catch {}
    if (!range) await delay(35);
  }
  if (!range) throw new Error('Не найдена сохранённая позиция EPUB');

  await waitForEpubRangeLayout(view, range, isCurrent);
  if (!isCurrent()) return undefined;

  const container = manager.container;
  const isVisible = () => {
    const containerRect = container.getBoundingClientRect();
    const iframeRect = view.iframe.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    // Range rectangles are relative to the iframe viewport, while the
    // manager container rectangle is relative to the host window.
    const rangeTop = iframeRect.top + rect.top;
    const rangeBottom = iframeRect.top + rect.bottom;
    return rect.height > 0 && rangeBottom > containerRect.top + 4 && rangeTop < containerRect.bottom - 4
      && iframeRect.bottom > containerRect.top && iframeRect.top < containerRect.bottom;
  };

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!isCurrent()) return undefined;
    const margin = options.align === 'start' ? 0 : Math.max(24, Math.round(container.clientHeight / 3));
    await scrollEpubRange(manager, view, range, margin, isCurrent);
    await waitForEpubLayout();
    if (!isCurrent()) return undefined;
    try { range = view.contents?.range(cfi) || range; } catch {}
    if (isVisible()) return range;
    await delay(60 * (attempt + 1));
  }
  throw new Error(`Не удалось восстановить позицию EPUB: ${section.href}`);
}

export async function displayEpubTocTarget(book, rendition, href, currentHref = '', isCurrent = () => true, canonical = false) {
  const rawHref = String(href || '').trim();
  if (!rawHref) throw new Error('В записи оглавления отсутствует ссылка');

  const resolved = canonical ? rawHref : resolveEpubTocTarget(book, rawHref, currentHref);
  if (!resolved) throw new Error('В оглавлении указана неизвестная глава');
  if (/^epubcfi\(/i.test(resolved)) {
    await displayEpub(rendition, resolved);
    if (isCurrent()) await waitForEpubLayout();
    return isCurrent();
  }

  const hashAt = resolved.indexOf('#');
  const resource = (hashAt >= 0 ? resolved.slice(0, hashAt) : resolved).split('?')[0];
  const fragment = hashAt >= 0 ? resolved.slice(hashAt + 1) : '';
  const section = book.spine?.get?.(resource) || book.spine?.get?.(rawHref);
  if (!section?.href) throw new Error(`Не удалось сопоставить ссылку оглавления со spine: ${rawHref}`);

  const manager = rendition.manager;
  const flow = rendition.settings?.flow || manager?.settings?.flow || '';
  const isContinuous = Boolean(manager?.container && isEpubContinuousFlow(flow, manager?.isPaginated));
  const existingView = getEpubSectionView(manager, section);
  console.info('Litora: EPUB target routing', {
    href: rawHref, resolved, section: section.href, fragment,
    flow, isPaginated: manager?.isPaginated, isContinuous,
    hasManagerContainer: Boolean(manager?.container),
    viewAlreadyRendered: Boolean(existingView)
  });

  // Paginated EPUBs use epub.js native fragment navigation.
  if (!isContinuous) {
    await displayEpub(rendition, fragment ? `${section.href}#${fragment}` : section.href);
    if (isCurrent()) await waitForEpubLayout();
    return isCurrent();
  }

  // epub.js 0.3.93's DefaultViewManager.display() scrolls an already-rendered
  // view to its beginning before applying a fragment. Reusing that path is
  // the visible "chapter start -> requested anchor" jump. If the view exists,
  // keep it in place and scroll directly to the target anchor.
  // ContinuousViewManager.update() queues destroy() for offscreen views while
  // a new iframe may still be rendering. Keep the requested section out of
  // those cleanup passes until its anchor has been positioned.
  const releaseTargetViewGuard = protectEpubSectionFromManagerCleanup(manager, section);
  try {
  const target = fragment ? `${section.href}#${fragment}` : section.href;
  const ensureTargetView = async () => {
    // Drain queued continuous-manager work before inspecting a cached view.
    // In particular, update() can have queued view.destroy() while the old
    // iframe still looks connected; reusing it before that task settles races
    // the next TOC click and leaves a displayed:false view with no iframe.
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);

    let candidate = getEpubSectionView(manager, section);
    if (isEpubSectionViewAttached(candidate)) return candidate;

    if (candidate) {
      // epub.js can retain a view object after its iframe has been detached or
      // while that iframe is between documents. DefaultViewManager.display()
      // may mistake that stale entry for a usable view and skip rendering it.
      // Remove the incomplete entry so display() creates a fresh iframe.
      console.warn('Litora: discarding incomplete EPUB section view', {
        section: section.href,
        sectionIndex: section.index,
        displayed: candidate.displayed,
        iframeConnected: candidate.iframe?.isConnected,
        iframeParented: candidate.iframe?.parentNode === candidate.element,
        hasDocumentBody: Boolean((candidate.iframe?.contentDocument || candidate.contents?.document)?.body)
      });
      if (typeof manager?.views?.remove === 'function') {
        manager.views.remove(candidate);
      } else if (typeof candidate.destroy === 'function') {
        candidate.destroy();
      }
    }

    // A delayed trim must not race the render of this target.
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);

    // For a not-yet-rendered section, pass the full fragment to epub.js. Its
    // manager applies the target offset before showing the newly loaded view.
    await displayEpub(rendition, target);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    await waitForEpubManagerQueue(manager, isCurrent);
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    return waitForEpubSectionView(manager, section, isCurrent);
  };

  let view = await ensureTargetView();
  if (!view || !isCurrent()) return false;
  await waitForEpubLayout();
  if (!isCurrent()) return false;
  console.info('Litora: EPUB target view acquired', {
    section: section.href,
    sectionIndex: section.index,
    viewSection: view.section?.href,
    viewSectionIndex: view.section?.index,
    iframeConnected: view.iframe?.isConnected,
    iframeDocTitle: view.iframe?.contentDocument?.title,
    contentsDocTitle: view.contents?.document?.title,
    sameDocument: view.iframe?.contentDocument === view.contents?.document
  });
  if (!isEpubSectionViewAttached(view)) {
    view = await ensureTargetView();
    if (!view || !isCurrent()) return false;
  }

  if (!fragment) {
    // A plain spine link targets the beginning of the section. Align an
    // already-rendered view directly; a newly displayed view is usually
    // already there, so this is a no-op in the common case.
    const container = manager.container;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!isCurrent()) return false;
      if (!isEpubSectionViewAttached(view)) {
        view = await ensureTargetView();
        if (!view || !isCurrent()) return false;
      }
      const containerRect = container.getBoundingClientRect();
      const iframeRect = view.iframe.getBoundingClientRect();
      const top = computeEpubContinuousTargetTop({
        scrollTop: container.scrollTop,
        containerTop: containerRect.top,
        iframeTop: iframeRect.top,
        targetTop: 0,
        margin: 18
      });
      if (Math.abs(container.scrollTop - top) > 2) {
        await scrollEpubManagerTo(manager, top, isCurrent);
      } else {
        await waitForEpubManagerQueue(manager, isCurrent);
      }
      await waitForEpubLayout();
      if (!isCurrent()) return false;
      if (!isEpubSectionViewAttached(view)) {
        view = await ensureTargetView();
        if (!view || !isCurrent()) return false;
      }
      const finalContainerRect = container.getBoundingClientRect();
      const finalIframeRect = view.iframe.getBoundingClientRect();
      const alignedTop = finalIframeRect.top - finalContainerRect.top;
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const atEnd = Math.abs(container.scrollTop - maxTop) <= 2;
      const visible = isEpubTargetStartVisible({
        targetTop:alignedTop,
        targetBottom:finalIframeRect.bottom - finalContainerRect.top,
        viewportHeight:container.clientHeight,
        atEnd
      });
      if (visible) return true;
      await delay(70 * (attempt + 1));
    }
    throw new Error(`Не удалось установить позицию главы ${section.href}`);
  }

  let anchor = null;
  const acquireTargetAnchor = async () => {
    if (!isEpubSectionViewAttached(view)) {
      view = await ensureTargetView();
      if (!view || !isCurrent()) return false;
    }
    const doc = view.iframe?.contentDocument || view.contents?.document;
    anchor = findEpubAnchor(doc, fragment);
    if (!anchor) {
      const anchorDeadline = Date.now() + 5000;
      while (!anchor && Date.now() < anchorDeadline && isCurrent() && isEpubSectionViewAttached(view)) {
        await delay(40);
        anchor = findEpubAnchor(view.iframe?.contentDocument || view.contents?.document, fragment);
      }
    }
    if (!anchor) throw new Error(`В главе ${section.href} не найден якорь #${fragment}`);
    const settleSectionHeight = async () => {
      // epub.js measures and expands the iframe after its contents resize.
      // A deep NCX anchor can exist before that expansion reaches the
      // continuous manager's scrollHeight. Scrolling earlier makes the
      // manager clamp at the old end of the section.
      const stable = await waitForEpubAnchorLayout(view, anchor, isCurrent);
      if (!isCurrent() || !stable) return false;
      if (typeof view.expand === 'function') view.expand();
      await waitForEpubLayout();
      if (!isCurrent()) return false;
      await waitForEpubManagerQueue(manager, isCurrent);
      return isCurrent() && isEpubSectionViewAttached(view) && anchor?.isConnected !== false;
    };
    if (!await settleSectionHeight()) {
      if (!isCurrent()) return false;
      view = await ensureTargetView();
      if (!view || !isCurrent()) return false;
      anchor = findEpubAnchor(view.iframe?.contentDocument || view.contents?.document, fragment);
      if (!anchor) throw new Error(`В главе ${section.href} не найден якорь #${fragment}`);
      if (!await settleSectionHeight()) return false;
    }
    return isCurrent();
  };

  if (!await acquireTargetAnchor()) return false;
  const container = manager.container;
  const getTargetTop = () => {
    if (!isEpubSectionViewAttached(view) || !anchor || anchor.isConnected === false) return null;
    const iframe = view.iframe;
    const containerRect = container?.getBoundingClientRect();
    if (!containerRect) return null;
    return iframe.getBoundingClientRect().top + anchor.getBoundingClientRect().top - containerRect.top;
  };
  const isAnchorPositioned = () => {
    const targetTop = getTargetTop();
    if (!Number.isFinite(targetTop)) return false;
    if (targetTop >= -8 && targetTop <= 48) return true;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const atEnd = Math.abs(container.scrollTop - maxTop) <= 2;
    return atEnd && targetTop >= -8 && targetTop < container.clientHeight - 4;
  };

  // A loaded same-XHTML view is never sent through rendition.display(): that
  // method would jump to the beginning of the XHTML before moving to the id.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!isCurrent()) return false;
    if (!isEpubSectionViewAttached(view) || anchor?.isConnected === false) {
      if (!await acquireTargetAnchor()) return false;
    }
    if (isAnchorPositioned()) {
      console.info('Litora: EPUB target positioned', { section: section.href, fragment, attempt });
      return true;
    }
    await scrollEpubAnchor(manager, view, anchor, isCurrent);
    if (!isCurrent()) return false;
    await waitForEpubLayout();
    if (!isCurrent()) return false;
    if (!isEpubSectionViewAttached(view) || anchor?.isConnected === false) {
      if (!await acquireTargetAnchor()) return false;
    }
    if (isAnchorPositioned()) return true;
    await delay(50 * (attempt + 1));
  }

  throw new Error(`Не удалось перейти к якорю #${fragment} в ${section.href}`);
  } finally {
    clearEpubManagerTrim(manager);
    releaseTargetViewGuard();
  }
}
