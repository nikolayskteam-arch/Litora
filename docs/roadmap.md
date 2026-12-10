# Current work

This page tracks concrete work that is not yet complete. It is intentionally short; completed work belongs in `CHANGELOG.md`.

## Open

- [ ] [EPUB 2 TOC navigation sometimes requires a second click](https://github.com/nikolayskteam-arch/Litora/issues/15) — reproduce with the supplied test book, identify the navigation lifecycle race (if present), fix it without arbitrary delays, and add regression coverage.

## Recently completed

- [x] Store the current Litora 1.0.9 source as normal Git files.
- [x] Build directly from the tracked source tree instead of reconstructing it from ZIP and Base64 patches.
- [x] Run unit, Windows packaging, packaged-reader smoke, and EPUB navigation/CFI stress checks in GitHub Actions.
