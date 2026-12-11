# Litora

Litora is a local-first desktop ebook library and reader for Windows. The application keeps its library data, reading progress, bookmarks, quotations and preferences on the user's device.

[![Windows build](https://github.com/nikolayskteam-arch/Litora/actions/workflows/build-windows.yml/badge.svg?branch=main)](https://github.com/nikolayskteam-arch/Litora/actions/workflows/build-windows.yml)

## Features

- Open **Моя библиотека** from the sidebar for a cover grid or list. Search by title, author or file, filter by collection, format, status and favorites, and load more books in batches of 48.
- While browsing, Ctrl+F focuses the catalog search. Esc clears the query first and then returns to reading. Ctrl+O adds books without opening them. The current book stays mounted and reading time is paused.
- EPUB reading with table of contents, search, bookmarks, quotations and reading-position restoration.
- Immediate approximate EPUB progress that becomes CFI-accurate after background indexing; the existing progress bar also supports click-and-drag seeking.
- Configurable wheel speed, smooth keyboard navigation and automatic scrolling.
- Support for PDF, FB2, TXT, DOCX, RTF, Markdown, HTML and CBZ.
- Library backup and restore.
- Portable Windows x64 build.

## Requirements

- Windows for running and packaging the portable application.
- Node.js `>=22.12.0` and npm.

## Development

```powershell
npm ci
npm run dev
```

Run syntax checks and the complete unit-test suite:

```powershell
npm run check
```

Build the portable Windows executable:

```powershell
npm run dist:win
```

The packaged executable is written to `release-1.11.0/`.

## Repository layout

| Path | Purpose |
|---|---|
| `main.cjs`, `preload.cjs` | Electron main process and preload bridge |
| `library-store.cjs`, `storage-utils.cjs` | Local library storage, backup and restore |
| `src/` | Renderer, UI, reader and document-format logic |
| `src/epub-navigation.js` | EPUB TOC resolution, navigation queue and scroll-coordinate helpers |
| `tests/` | Unit and regression tests |
| `scripts/` | Windows smoke tests and EPUB reader stress tests |
| `assets/` | Application icons |
| `docs/` | Engineering audit, test-book diagnostics and current roadmap |
| `archive/` | Historical source archive and legacy patch inputs; not used by CI |

## Continuous integration

GitHub Actions checks out the tracked source tree, installs locked dependencies with `npm ci`, runs `npm run check`, builds the Windows portable executable and runs packaged-reader and EPUB stress tests.

The build no longer reconstructs the application from a ZIP archive or applies a chain of Base64 patches. Build artifacts are retained by GitHub Actions for 30 days.

## Project status

The active development branch is `main`. Current open work is tracked in the [roadmap](docs/roadmap.md) and [GitHub Issues](https://github.com/nikolayskteam-arch/Litora/issues).

## Project policies

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
