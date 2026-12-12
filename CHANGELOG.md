## 1.12.1 — Cover actions in the library grid

- Keep the actions menu and format badge visible above loaded cover images. Test the menu in Chrome and remove and restore a covered EPUB in Electron.

## 1.12.0 — Reading motion and library performance

- Adjust wheel distance for all books or just the current book. Keep fractional steps, support reduced motion and give user input priority over EPUB alignment.
- Remove books from the catalog or book details. Undo the last removal across restarts until the next removal or backup import. Backups exclude removed books.
- Reuse catalog cards and visible sidebar rows. Coalesce pending edits, cache covers separately and preserve portable ZIP compatibility.
- Open the saved PDF page first, index text in the background and keep only the current search result pinned. Reuse text indexes for highlights.
- Measure real scroll distance, automatic motion and catalog work on Windows in Electron and Chrome.

## 1.11.0 — My Library
- Open the sidebar library heading to browse a grid or list, search and filter the full library and change favorites.
- Return to the same reader and pause reading time while browsing. Keep the query, filters and list position for the session.
- Add books without leaving the catalog. Show recoverable errors for unreadable files and rejected saves.
- Add catalog checks with 1,000 synthetic records, two window sizes, three themes and a real Chromium layout.

## 1.10.2 — restore and reader fixes
- Preserve local positions, collections, favorites and notes on merge. Validate rollback files and use verified archive bytes when repairing missing or damaged copies. Skip unrelated documents with reused IDs.
- Offer an independent choice to restore reading preferences, enabled by default for an empty library.
- Reload evicted PDF text layers for bookmarks, restore their highlights and search across adjacent runs.
- Replace the unsupported note prompt with the existing dialog, including cancellation, clearing and re-adding notes.
- Guard EPUB Home and End across book changes, seek relative to the correct section before indexing and cache TOC lookups.

## 1.10.1 — reader controls and EPUB navigation fixes
- Removed global smooth scrolling from epub.js's manager container. Chapter navigation and wheel input now remain immediate instead of being interrupted by overlapping CSS animations.
- Forwarded wheel input from EPUB iframes with instant scrolling while preserving configured speed; pointer and touch interaction now pauses automatic scrolling.
- Reworked automatic scrolling to advance the actual scroll position by elapsed time, guard stale animation frames, and stop at the end or when the scroll target stalls.
- Stop automatic scrolling before TOC, bookmark, and search navigation so a chapter jump cannot be immediately scrolled away.
- Improved chapter-navigation error feedback and extended Chromium coverage for EPUB auto-scroll followed by a TOC jump.
- Verify stored book hashes when reading and exporting backups; duplicate imports repair corrupted local book bytes instead of silently deduplicating against them.
- Bumped the portable Windows build to 1.10.1 so the fixed build is distinguishable from the original 1.10.0 artifact.

## 1.10.0 — EPUB progress and reader controls
- Fixed EPUB progress staying at 0% while epub.js builds its CFI location map: the existing single progress indicator now uses a spine/page estimate immediately and switches to exact CFI progress when indexing completes.
- Added configurable wheel speed, smooth keyboard transitions, adjustable automatic scrolling, and Home/End, PageUp/PageDown, Space and arrow-key navigation.
- Made the existing progress bar seekable by click, drag and keyboard, without adding any second counter.
- Kept the footer layout unchanged: one progress percentage, one progress bar and one reading-time display.
- Added unit and Chromium regression coverage for early EPUB progress, settings, keyboard controls and automatic scrolling.
- Persisted and validated wheel speed, smooth-scrolling and auto-scroll preferences globally and per book; corrected the near-start progress-seek smoke assertion.

## 1.0.9 — EPUB 2 navigation and bookmark reliability
- Unified chapter, bookmark, saved-position and search navigation through one latest-request queue so overlapping jumps cannot race each other.
- Restores EPUB CFI bookmarks only after the target spine view and iframe are actually ready; waits for stable text layout and verifies the selected range is visible before returning.
- Bookmark activation now restores the saved text selection as well as scrolling to its exact CFI.
- Improved continuous-scroll alignment at the end of long books where the scroll position is clamped.
- Added a generated EPUB 2 regression book with 407 spine documents and 419 NCX links; stress-tests repeated first-click jumps to distant chapters and return to a CFI bookmark.

## 1.0.7 — библиотека, резервное копирование и чтение

Исправлены потеря прогресса и конфликты сохранения, частичное восстановление из ZIP, поиск и переходы EPUB, закладки PDF, примечания FB2 и кодировки RTF. Результаты проверок и инструкции приведены в AUDIT.md.

## 1.0.6 — EPUB TOC jump fix

- Fixed chapter/fragment navigation in continuous EPUB mode.
- The reader now displays the spine document first, then calculates the anchor's absolute position across the whole-book scroll container.
- Avoids an epub.js 0.3.x continuous-manager path that can lose the rendered view's offset when navigating to a fragment in an already-rendered section.
- Added regression tests for absolute scroll-coordinate calculation.
- Retains the 1.0.5 EPUB viewport and wheel/trackpad fixes.

## 1.0.6 — EPUB scroll and navigation fix

- Bound the app's grid/flex reader area with `min-height: 0` and a `minmax(0, 1fr)` grid row so the EPUB manager gets a real viewport.
- Forward wheel and touchpad deltas from EPUB.js iframes to the manager scroll container; wheel input inside the iframe no longer gets trapped.
- Prefer exact NCX-to-spine href lookup before path-resolution fallback for EPUB 2 books.
- Added regression tests for iframe wheel forwarding, bounded layout, and OPF-relative NCX links.
- Fixed the Windows builder's npm invocation with `call` so the BAT continues after `npm.cmd`.

## 1.0.4 — EPUB scrolling fix
- Fixed the EPUB continuous-scroll container sizing: the EPUB reader now has a bounded height and its own scroll area, allowing epub.js to append subsequent spine sections while scrolling.
- Kept a single continuous view manager when switching between continuous and paginated EPUB modes.
- Strengthened chapter navigation by resolving the target to an exact epub.js spine href before display.
- Added regression tests for EPUB rendering mode and viewport sizing.


## 1.0.3 — full project audit
- Fixed a duplicate `async` token in the EPUB navigation handler that could stop the 1.0.2 renderer from compiling as an ES module.
- Moved EPUB NAV/NCX href resolution into a tested helper; supports nested navigation documents, relative paths, encoded filenames, fragments and fragment-only links; refuses ambiguous suffix matches.
- Added a spine-based fallback TOC when an EPUB has no usable NAV/NCX table of contents.
- Added 6 EPUB path-resolution tests and 5 storage/validation tests.
- Fixed stale async book-open operations so a slow previous book cannot overwrite the book opened afterwards.
- Fixed reading-mode state, keyboard page navigation, horizontal wheel scrolling and page-mode progress restoration.
- Restores non-EPUB reading progress proportionally after images/layout settle, rather than relying only on stale pixel offsets.
- Fixed PDF selection bookmark page anchors; PDF canvases now render lazily near the visible area to reduce peak memory use.
- Fixed FB2 decoding for Windows-1251 files.
- Fixed EPUB annotation deletion and prevented duplicate highlight annotations.
- Added backup recovery for a damaged library state, serialized writes and stricter validation of settings, bookmarks, IDs, filenames and cover images. Removed a risky data-folder fallback to the temporary extraction path of portable EXEs; automatically migrates a previous AppData library into the portable data folder when the latter is empty.
- Restricted the import list to formats the reader actually supports; MOBI, AZW3 and CBR are no longer advertised as readable formats.
- Added a Content Security Policy and blocked arbitrary local-file navigation from the app window.
- Updated build tooling to Electron 45.6.2, electron-builder 26.18.1 and Vite 8.4.2. Updated DOMPurify to 3.5.1, Marked to 18.4.1, Mammoth to 1.13.1 and JSZip to 3.10.2. Requires Node.js 22.12 or newer for building.
- Added a build-time syntax/test check before packaging.

## 1.0.2
- Attempted to fix EPUB table-of-contents navigation for links relative to nested NAV/NCX documents. This version contained a renderer syntax issue and should not be used.

## 1.0.1
- Added more reliable chapter/page navigation for FB2, EPUB, PDF and CBZ.
- Added active chapter highlighting and clearer navigation error messages.
- Enabled UTF-8 console output in the Windows build script.

## 1.0.0
- Reworked Litora as a native desktop Electron application.
- Added Windows x64 portable EXE packaging configuration.
- Added GitHub Actions Windows build workflow.
- Added EPUB.js reader with continuous and paginated modes.
- Added FB2, TXT, PDF, CBZ, DOCX, Markdown and HTML readers.
- Added library metadata, covers, favorites, collections and sorting.
- Added quote bookmarks with context anchors, notes, tags and color highlights.
- Added reading progress, per-book settings and backup import/export.

