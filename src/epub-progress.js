/**
 * Returns the best available whole-book EPUB position.
 * CFI locations are exact once epub.js has indexed the spine. Before that,
 * the visible section/page gives a stable approximation without waiting for
 * background indexing to finish.
 */
export function getEpubProgress(location, book) {
  if (!location) return null;
  if (location.atStart) return 0;
  if (location.atEnd) return 1;
  const start = location.start;
  if (!start) return null;
  const locations = book?.locations;
  if (start.cfi && locations && Number(locations.total) > 0 && typeof locations.length === 'function' && locations.length() > 0) {
    const exact = typeof locations.percentageFromCfi === 'function' ? locations.percentageFromCfi(start.cfi) : Number(start.percentage);
    if (Number.isFinite(exact)) return Math.max(0, Math.min(1, exact));
  }
  const sectionCount = Number(book?.spine?.length ?? book?.spine?.spineItems?.length);
  const sectionIndex = Number(start.index);
  if (!Number.isFinite(sectionCount) || sectionCount <= 0 || !Number.isFinite(sectionIndex) || sectionIndex < 0) return null;
  const page = Number(start.displayed?.page);
  const totalPages = Number(start.displayed?.total);
  const sectionProgress = Number.isFinite(page) && Number.isFinite(totalPages) && totalPages > 0
    ? Math.max(0, Math.min(1, (page - 1) / totalPages)) : 0;
  return Math.max(0, Math.min(1, (sectionIndex + sectionProgress) / sectionCount));
}
