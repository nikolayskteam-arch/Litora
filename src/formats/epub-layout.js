import { computeEpubContinuousTargetTop } from '../epub-navigation.js';

export async function waitForEpubLayout() {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// epub.js 0.3.93's continuous manager can resolve fill() after check() has
// queued its final update(). A queue barrier makes us wait for that update
// (and any work it enqueues) before trusting the target iframe.
export async function waitForEpubManagerQueue(manager, isCurrent = () => true, timeout = 5000) {
  const queue = manager?.q;
  if (!queue || typeof queue.enqueue !== 'function') {
    await waitForEpubLayout();
    return isCurrent();
  }

  const deadline = Date.now() + timeout;
  let stableRounds = 0;
  while (Date.now() < deadline) {
    if (!isCurrent()) return false;
    clearEpubManagerTrim(manager);
    const remaining = deadline - Date.now();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('EPUB: очередь отображения не завершилась вовремя')),
        remaining
      );
      Promise.resolve(queue.enqueue(() => undefined)).then(
        () => { clearTimeout(timer); resolve(); },
        error => { clearTimeout(timer); reject(error); }
      );
    });
    if (!isCurrent()) return false;
    await waitForEpubLayout();

    const pending = typeof queue.length === 'function' ? queue.length() : 0;
    if (!queue.running && pending === 0) {
      // A manager task can enqueue view.destroy() behind this barrier. Require
      // several quiet rounds, separated by the scroll debounce window, before
      // trusting a cached iframe.
      stableRounds += 1;
      if (stableRounds >= 3) return true;
      await delay(35);
    } else {
      stableRounds = 0;
    }
  }

  throw new Error('EPUB: менеджер прокрутки не завершил обновление');
}

// Wait for epub.js to process the scroll event as well as its internal queue.
// The manager emits "scroll" only after its debounced onScroll handler has
// enqueued the corresponding check().
export async function scrollEpubManagerTo(manager, top, isCurrent = () => true) {
  const container = manager?.container;
  if (!container) return false;

  // display() may leave epub.js's one-shot silent-scroll flag set when the
  // requested section was already at the current offset and no scroll event
  // was emitted. Clear it before starting a new, observable navigation scroll.
  if ('ignore' in manager) manager.ignore = false;

  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const targetTop = Math.min(maxTop, Math.max(0, Number(top) || 0));
  const previousTop = container.scrollTop;
  if (Math.abs(previousTop - targetTop) <= 2) {
    return waitForEpubManagerQueue(manager, isCurrent);
  }

  let waitForScroll = null;
  let cancelScrollWait = null;
  if (typeof manager.on === 'function' && typeof manager.off === 'function') {
    waitForScroll = new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        manager.off('scroll', onScroll);
      };
      const onScroll = () => { cleanup(); resolve(true); };
      cancelScrollWait = () => { cleanup(); resolve(false); };
      manager.on('scroll', onScroll);
      timer = setTimeout(() => {
        cleanup();
        reject(new Error('EPUB: не дождались завершения прокрутки главы'));
      }, 2000);
    });
  }

  if (!isCurrent()) { cancelScrollWait?.(); return false; }
  if (typeof manager.scrollTo === 'function') manager.scrollTo(container.scrollLeft, targetTop, false);
  else container.scrollTop = targetTop;
  if (Math.abs(container.scrollTop - targetTop) > 2) container.scrollTop = targetTop;

  if (waitForScroll && Math.abs(container.scrollTop - previousTop) > 2) await waitForScroll;
  else if (cancelScrollWait) cancelScrollWait();

  if (!isCurrent()) return false;
  return waitForEpubManagerQueue(manager, isCurrent);
}

export function getEpubSectionView(manager, section) {
  const views = manager?.views?.all?.() || [];
  const exact = views.find(view =>
    view?.section?.index === section?.index &&
    view?.displayed !== false &&
    view?.iframe
  );
  if (exact) return exact;
  const found = manager?.views?.find?.(section);
  return found?.iframe && found.displayed !== false ? found : null;
}

export function isEpubSectionViewAttached(view) {
  const iframe = view?.iframe;
  const doc = iframe?.contentDocument || view?.contents?.document;
  return Boolean(
    iframe &&
    iframe.isConnected !== false &&
    view.displayed !== false &&
    doc?.documentElement &&
    doc?.body
  );
}

export function clearEpubManagerTrim(manager) {
  // ContinuousViewManager schedules a delayed trim after updating offscreen
  // views. While a target iframe is loading, that trim can run before the new
  // view is marked displayed and remove the very section being navigated to.
  if (manager?.trimTimeout) {
    clearTimeout(manager.trimTimeout);
    manager.trimTimeout = undefined;
  }
}

const epubManagerCleanupGuards = new WeakMap();

export function protectEpubSectionFromManagerCleanup(manager, section) {
  if (!manager || !section || typeof manager.update !== 'function') return () => {};

  let guard = epubManagerCleanupGuards.get(manager);
  if (!guard) {
    const originalUpdate = manager.update;
    const originalErase = manager.erase;
    const protectedSections = new Map();

    const wrappedUpdate = function (...args) {
      const views = this.views;
      if (!views || typeof views.all !== 'function' || !protectedSections.size) {
        return originalUpdate.apply(this, args);
      }

      // update() synchronously snapshots views.all() and may enqueue
      // view.destroy() for entries it considers offscreen. Exclude the active
      // target only for that synchronous pass; keep the manager's real view
      // collection intact for navigation and rendering code.
      const hadOwnAll = Object.prototype.hasOwnProperty.call(views, 'all');
      const originalAll = views.all;
      const snapshot = originalAll.call(views);
      const filtered = snapshot.filter(view => !protectedSections.has(view?.section?.index));
      if (filtered.length === snapshot.length) {
        return originalUpdate.apply(this, args);
      }

      views.all = () => filtered;
      try {
        return originalUpdate.apply(this, args);
      } finally {
        if (hadOwnAll) views.all = originalAll;
        else delete views.all;
      }
    };

    const wrappedErase = function (view, ...args) {
      if (protectedSections.has(view?.section?.index)) {
        console.debug('Litora: skipped trimming the active EPUB target view', {
          section: view.section?.href,
          sectionIndex: view.section?.index
        });
        return;
      }
      return typeof originalErase === 'function'
        ? originalErase.call(this, view, ...args)
        : undefined;
    };

    manager.update = wrappedUpdate;
    if (typeof originalErase === 'function') manager.erase = wrappedErase;
    guard = { originalUpdate, originalErase, wrappedUpdate, wrappedErase, protectedSections };
    epubManagerCleanupGuards.set(manager, guard);
  }

  const sectionIndex = section.index;
  guard.protectedSections.set(sectionIndex, (guard.protectedSections.get(sectionIndex) || 0) + 1);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    const count = guard.protectedSections.get(sectionIndex) || 0;
    if (count <= 1) guard.protectedSections.delete(sectionIndex);
    else guard.protectedSections.set(sectionIndex, count - 1);

    if (guard.protectedSections.size === 0) {
      if (manager.update === guard.wrappedUpdate) manager.update = guard.originalUpdate;
      if (manager.erase === guard.wrappedErase) manager.erase = guard.originalErase;
      epubManagerCleanupGuards.delete(manager);
    }
  };
}

export async function waitForEpubSectionView(manager, section, isCurrent, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isCurrent()) return null;
    clearEpubManagerTrim(manager);
    const view = getEpubSectionView(manager, section);
    // A cached epub.js view can exist before its iframe has been attached or
    // its body has finished loading. Do not treat that intermediate state as
    // a successful first-click navigation.
    if (isEpubSectionViewAttached(view)) {
      return view;
    }
    await delay(35);
  }
  const matchingViews = (manager?.views?.all?.() || [])
    .filter(view => view?.section?.index === section?.index)
    .map(view => ({
      displayed: view.displayed,
      iframeConnected: view.iframe?.isConnected,
      iframeParented: Boolean(view.iframe?.parentNode),
      elementConnected: view.element?.isConnected,
      hasDocumentBody: Boolean((view.iframe?.contentDocument || view.contents?.document)?.body)
    }));
  console.error('Litora: EPUB section view did not become ready ' + JSON.stringify({
    section: section.href,
    sectionIndex: section.index,
    matchingViews,
    viewCount: (manager?.views?.all?.() || []).length,
    trimTimeoutPending: Boolean(manager?.trimTimeout),
    managerQueueLength: typeof manager?.q?.length === 'function' ? manager.q.length() : null,
    managerQueueRunning: manager?.q?.running,
    scrollTop: manager?.container?.scrollTop,
    scrollHeight: manager?.container?.scrollHeight
  }));
  throw new Error(`Глава не успела загрузиться: ${section.href}`);
}

export function findEpubAnchor(doc, fragment) {
  let id = String(fragment || '');
  try { id = decodeURIComponent(id); } catch {}
  return doc?.getElementById?.(id)
    || Array.from(doc?.getElementsByName?.(id) || [])[0]
    || null;
}

export async function waitForEpubAnchorLayout(view, anchor, isCurrent, timeout = 2600) {
  const doc = view?.iframe?.contentDocument || view?.contents?.document;
  if (!doc || !anchor || !view?.iframe) return false;

  // Fonts and images above the target can change the iframe's geometry after
  // the initial render. Wait briefly for both before calculating the scroll.
  if (doc.fonts?.ready) await Promise.race([doc.fonts.ready.catch(() => {}), delay(1200)]);
  const imageDecode = Promise.all(Array.from(doc.images || []).map(image =>
    typeof image.decode === 'function' ? image.decode().catch(() => {}) : Promise.resolve()
  ));
  await Promise.race([imageDecode, delay(2200)]);
  if (!isCurrent()) return false;
  const deadline = Date.now() + timeout;
  let previous = '';
  let stableFrames = 0;
  while (Date.now() < deadline) {
    if (!isCurrent() || !view?.iframe || view.iframe.isConnected === false || anchor.isConnected === false) return false;
    const rect = anchor.getBoundingClientRect();
    const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
    const signature = [
      Math.round(rect.top * 2) / 2,
      Math.round(rect.height * 2) / 2,
      height
    ].join(':');
    if (signature === previous) stableFrames += 1;
    else stableFrames = 0;
    if (stableFrames >= 2) return true;
    previous = signature;
    await delay(45);
  }
  return isCurrent();
}

export async function waitForEpubRangeLayout(view, range, isCurrent, timeout = 3000) {
  const doc = view?.iframe?.contentDocument || view?.contents?.document;
  if (!doc || !range) return false;
  if (doc.fonts?.ready) await Promise.race([doc.fonts.ready.catch(() => {}), delay(1200)]);
  const imageDecode = Promise.all(Array.from(doc.images || []).map(image =>
    typeof image.decode === 'function' ? image.decode().catch(() => {}) : Promise.resolve()
  ));
  await Promise.race([imageDecode, delay(1800)]);
  if (!isCurrent()) return false;
  const deadline = Date.now() + timeout;
  let previous = '';
  let stableFrames = 0;
  while (Date.now() < deadline) {
    if (!isCurrent()) return false;
    const rect = range.getBoundingClientRect();
    const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
    const signature = [Math.round(rect.top * 2) / 2, Math.round(rect.bottom * 2) / 2, height].join(':');
    if (signature === previous) stableFrames += 1;
    else stableFrames = 0;
    if (stableFrames >= 2) return true;
    previous = signature;
    await delay(45);
  }
  return isCurrent();
}

export async function scrollEpubRange(manager, view, range, margin = 18, isCurrent = () => true) {
  const container = manager.container;
  const rect = range.getBoundingClientRect();
  const top = computeEpubContinuousTargetTop({
    scrollTop: container.scrollTop,
    containerTop: container.getBoundingClientRect().top,
    iframeTop: view.iframe.getBoundingClientRect().top,
    targetTop: rect.top,
    margin
  });
  await scrollEpubManagerTo(manager, top, isCurrent);
  return container.scrollTop;
}

export async function scrollEpubAnchor(manager, view, anchor, isCurrent = () => true) {
  const container = manager?.container;
  const iframe = view?.iframe;
  if (!container || !iframe || iframe.isConnected === false || !anchor?.getBoundingClientRect) return false;
  const top = computeEpubContinuousTargetTop({
    scrollTop: container.scrollTop,
    containerTop: container.getBoundingClientRect().top,
    iframeTop: iframe.getBoundingClientRect().top,
    targetTop: anchor.getBoundingClientRect().top
  });
  if (!Number.isFinite(top)) return false;
  await scrollEpubManagerTo(manager, top, isCurrent);
  return isCurrent() ? container.scrollTop : false;
}
