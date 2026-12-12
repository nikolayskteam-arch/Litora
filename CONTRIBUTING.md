# Contributing to Litora

Thanks for helping improve Litora.

## Before changing code

1. Start from the latest `main`.
2. Create a focused branch:
   - `fix/<short-description>` for bug fixes;
   - `feat/<short-description>` for features;
   - `chore/<short-description>` for maintenance and documentation.
3. Keep each pull request focused on one change.

After a pull request is merged, the repository cleanup workflow removes its head branch when the branch still points to the exact merged commit and no open pull request uses it.

## Local development

Requirements: Windows for the packaged desktop app, Node.js `>=22.12.0`, and npm.

```powershell
npm ci
npm run dev
```

Before opening a pull request, run:

```powershell
npm run check
```

To build the portable Windows executable:

```powershell
npm run dist:win
```

The output is written to `release-1.12.0/`.

## Reader and EPUB changes

- Add or update regression tests in `tests/`.
- Prefer tests that verify the actual visible reader result, not only internal state or CSS classes.
- When investigating an EPUB, record its format, spine/TOC characteristics and reproducible navigation steps.
- Do not commit copyrighted books, personal libraries, backups, reading history, or other user data. Share a test book privately when permission allows.
- Avoid fixed sleeps as a substitute for waiting on a real reader state or navigation event.

## Pull requests

- Explain the problem and the intended behavior.
- Include reproduction steps for bug fixes.
- List the tests you ran and their results.
- Update `CHANGELOG.md` when a user-visible behavior changes.
- Keep generated installers, temporary logs, and local build output out of commits.

The Git-tracked application source lives at the repository root and under `src/`. The `archive/` directory is historical reference material; do not use it as the source for new changes.
