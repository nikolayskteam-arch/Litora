/**
 * Resolve EPUB navigation links to the exact href used by an epub.js spine item.
 * EPUB NAV/NCX hrefs are relative to the navigation document, not necessarily
 * to the package document. The helper is deliberately independent of the DOM
 * so its path handling can be tested without opening the desktop app.
 */

const INTERNAL_ORIGIN = 'https://litora.invalid';

/** Explicit rendition flow wins over a manager flag that may lag during a mode change. */
export function isEpubPaginatedFlow(flow, isPaginated) {
  if (flow === 'paginated') return true;
  if (flow === 'scrolled-continuous' || flow === 'scrolled-doc') return false;
  return isPaginated === true;
}

export function isEpubContinuousFlow(flow, isPaginated) {
  if (flow === 'paginated') return false;
  if (flow === 'scrolled-continuous' || flow === 'scrolled-doc') return true;
  return isPaginated === false;
}

export function normalizeEpubPath(value) {
  let input = String(value ?? '').trim().replace(/\\/g, '/');
  if (!input) return '';

  // Remove URL origin while retaining the path for epub.js absolute URLs.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      if (parsed.origin !== INTERNAL_ORIGIN) input = parsed.pathname;
      else input = parsed.pathname;
    } catch {
      return '';
    }
  } else if (/^blob:/i.test(input)) {
    try { input = new URL(input).pathname; } catch { return ''; }
  }

  input = input.split(/[?#]/, 1)[0].replace(/^\/+/, '');
  if (!input) return '';

  const parts = [];
  for (const rawPart of input.split('/')) {
    if (!rawPart || rawPart === '.') continue;
    let part = rawPart;
    try { part = decodeURIComponent(rawPart); } catch {}
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function resolveRelativePath(directory, href) {
  const base = String(directory || '').replace(/\\/g, '/');
  const target = String(href || '').replace(/\\/g, '/');
  if (target.startsWith('/')) return normalizeEpubPath(target);
  return normalizeEpubPath(`${base}${target}`);
}

function safeBookResolve(book, href) {
  if (!href || typeof book?.resolve !== 'function') return '';
  try { return normalizeEpubPath(book.resolve(href, false) || ''); }
  catch { return ''; }
}

function sectionPaths(book, section) {
  const values = [normalizeEpubPath(section?.href), safeBookResolve(book, section?.href)];
  return [...new Set(values.filter(Boolean))];
}

// The EPUB spine is immutable after loading. Index both forms of each path
// once per book, retaining ambiguity when two sections share a candidate.
const pathIndexes = new WeakMap();
function spineIndex(book, items) {
  const cached = pathIndexes.get(items);
  if (cached?.book === book && cached?.length === items.length) return cached;
  const exact = new Map(), paths = new Map();
  for (const section of items) {
    const aliases = sectionPaths(book, section);
    paths.set(section, aliases);
    for (const name of aliases) exact.set(name, exact.has(name) ? null : section);
  }
  const index = { book, length:items.length, exact, paths };
  pathIndexes.set(items, index);
  return index;
}

// Unlike the TOC, a footnote is relative to the chapter containing the link.
export function resolveEpubLink(book,section,href) {
  const link = splitHref(href);
  if (!link || link.cfi) return link?.cfi || null;
  if (!link.resource) return section.href + link.fragment;
  const base = safeBookResolve(book,section.href) || normalizeEpubPath(section.href);
  const target = resolveRelativePath(base.slice(0,base.lastIndexOf('/')+1),link.resource);
  const match = spineIndex(book,book.spine.spineItems).exact.get(target);
  return match ? match.href + link.fragment : null;
}

function splitHref(href) {
  const raw = String(href || '').trim();
  if (!raw) return null;
  if (/^epubcfi\(/i.test(raw)) return { cfi: raw };
  if (raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;

  const hashAt = raw.indexOf('#');
  const fragment = hashAt >= 0 ? raw.slice(hashAt) : '';
  const beforeFragment = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
  const resource = beforeFragment.split('?')[0];
  return { resource, fragment };
}

/**
 * Returns a canonical spine href plus any fragment, an EPUB CFI, or null when
 * the link cannot be mapped unambiguously to a spine item.
 */
export function resolveEpubTocTarget(book, href, currentHref = '') {
  const parsed = splitHref(href);
  if (!parsed) return null;
  if (parsed.cfi) return parsed.cfi;

  let resource = parsed.resource;
  if (!resource) resource = String(currentHref || '').split(/[?#]/, 1)[0];
  if (!resource) return null;

  const navPath = book?.packaging?.navPath || book?.packaging?.ncxPath || '';
  // Some epub.js builds expose a package-resolved navPath; others expose the
  // raw OPF-relative path. Keep both candidates so a prefixed path is not
  // accidentally prefixed twice.
  const navPaths = [...new Set([safeBookResolve(book, navPath), normalizeEpubPath(navPath)].filter(Boolean))];
  const navRelativePaths = navPaths.map(nav => {
    const directory = nav.includes('/') ? nav.slice(0, nav.lastIndexOf('/') + 1) : '';
    return directory ? resolveRelativePath(directory, resource) : '';
  });
  const packageRelativePath = safeBookResolve(book, resource);
  const rawPath = normalizeEpubPath(resource);
  const candidates = [...new Set([...navRelativePaths, packageRelativePath, rawPath].filter(Boolean))];
  const spineItems = book?.spine?.spineItems || [];

  // Prefer exact path matches, which are safe even when filenames repeat in
  // different folders.
  const index = spineIndex(book, spineItems);
  for (const candidate of candidates) {
    if (!index.exact.has(candidate)) continue;
    const match = index.exact.get(candidate);
    return match ? `${match.href}${parsed.fragment}` : null;
  }

  // epub.js may already know how to resolve a direct href or an idref.
  try {
    const direct = book?.spine?.get?.(resource);
    if (direct?.href) return `${direct.href}${parsed.fragment}`;
  } catch {}

  // Some older books use a root-relative or differently cased prefix. Permit
  // only one unique suffix match; never guess between duplicate chapter names.
  const matches = spineItems.filter(section => {
    const paths = index.paths.get(section);
    return candidates.some(candidate => paths.some(path =>
      candidate.endsWith(`/${path}`) || path.endsWith(`/${candidate}`)
    ));
  });
  if (matches.length === 1) return `${matches[0].href}${parsed.fragment}`;
  return null;
}


function epubHrefLabel(href, index) {
  let label = String(href || '').split(/[?#]/, 1)[0].split('/').pop() || `Раздел ${index + 1}`;
  try { label = decodeURIComponent(label); } catch {}
  return label.replace(/\.(xhtml?|html?)$/i, '').replace(/[_-]+/g, ' ');
}

/** Flatten EPUB 2 NCX / EPUB 3 NAV hierarchy without dropping nested entries. */
export function flattenEpubToc(items, depth = 0, output = []) {
  for (const item of items || []) {
    const children = Array.isArray(item?.subitems)
      ? item.subitems
      : Array.isArray(item?.children) ? item.children : [];
    output.push({
      label: `${'　'.repeat(Math.min(depth, 3))}${item?.label || item?.title || 'Раздел'}`,
      href: item?.href || item?.url || '',
      id: item?.id || '',
      subitems: children
    });
    if (children.length) flattenEpubToc(children, depth + 1, output);
  }
  return output;
}

/**
 * Build a reader-ready TOC as soon as epub.js has loaded navigation.
 * Older / damaged EPUBs may have no usable NCX/NAV, so fall back to the spine.
 */
export function buildEpubToc(book, navigation, currentHref = '') {
  const navigationItems = flattenEpubToc(navigation?.toc || []);
  const source = navigationItems.length ? 'navigation' : 'spine';
  const items = navigationItems.length ? navigationItems : (book?.spine?.spineItems || []).map((section, index) => ({
    label: epubHrefLabel(section?.href, index),
    href: section?.href || '',
    id: section?.idref || '',
    subitems: []
  }));

  for (const item of items) {
    const resolved = resolveEpubTocTarget(book, item.href, currentHref);
    item.resource = (resolved || '').split('#')[0];
  }

  return { items, source };
}

/**
 * Convert a target element's iframe viewport coordinates into an absolute
 * vertical scroll position inside epub.js' continuous manager container.
 * This deliberately includes the iframe's position: epub.js 0.3.x can find an
 * already-rendered spine view but then scroll using only the fragment's local
 * offset, losing the view's offset within the whole-book scroll container.
 */
export function computeEpubContinuousTargetTop({
  scrollTop = 0,
  containerTop = 0,
  iframeTop = 0,
  targetTop = 0,
  margin = 18
} = {}) {
  const values = [scrollTop, containerTop, iframeTop, targetTop, margin].map(Number);
  if (!values.every(Number.isFinite)) return 0;
  return Math.max(0, values[0] + values[2] - values[1] + values[3] - values[4]);
}


/**
 * Serialize chapter navigation. When the user clicks several TOC entries
 * while an EPUB is still rendering, only the newest queued request is kept.
 * The active request receives an isCurrent() guard to stop before applying a
 * stale scroll position after a newer click has arrived.
 */
export function createLatestTaskQueue() {
  let tail = Promise.resolve();
  let generation = 0;

  return {
    enqueue(task) {
      const request = ++generation;
      const isCurrent = () => request === generation;
      const result = tail.catch(() => {}).then(async () => {
        if (!isCurrent()) return { superseded: true };
        return task(isCurrent);
      });
      tail = result.catch(() => {});
      return result;
    },
    invalidate() {
      generation += 1;
    }
  };
}


/** Whether a chapter start is visible after a continuous-flow jump. */
export function isEpubTargetStartVisible({
  targetTop = 0,
  targetBottom = 0,
  viewportHeight = 0,
  atEnd = false,
  alignmentTolerance = 28,
  visibilityTolerance = 4
} = {}) {
  const values = [targetTop, targetBottom, viewportHeight, alignmentTolerance, visibilityTolerance].map(Number);
  if (!values.every(Number.isFinite) || viewportHeight <= 0) return false;
  const [top, bottom, height, align, visible] = values;
  if (bottom <= visible || top >= height - visible) return false;
  return (top >= -align && top <= align) || (atEnd && top < height - visible);
}

/** Convert a within-section fraction into a vertical scroll offset. */
export function computeEpubSectionProgressTarget({
  progress = 0, scrollHeight = 0, clientHeight = 0,
  sectionTop = 0, sectionHeight = scrollHeight
} = {}) {
  const values = [progress, scrollHeight, clientHeight, sectionTop, sectionHeight].map(Number);
  if (!values.every(Number.isFinite)) return 0;
  const fraction = Math.max(0, Math.min(1, values[0]));
  const maximum = Math.max(0, values[1] - values[2]);
  const start = Math.max(0, values[3]);
  const extent = Math.max(0, Math.min(values[4], maximum - start));
  return Math.min(maximum, start + extent * fraction);
}
