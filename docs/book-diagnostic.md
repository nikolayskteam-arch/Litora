# Litora 1.0.6 — EPUB navigation follow-up

## User-reported issue

Continuous EPUB scrolling works in 1.0.5, but selecting the fourth chapter in the supplied EPUB does not navigate reliably.

## Fixture facts

The uploaded book is EPUB 2.0. Its NCX entry for “Глава четвёртая. Подземный купол” points to `ch1-4.xhtml#id6`. The OPF spine contains `ch1-4.xhtml` at index 5 (zero-based), and the XHTML document contains the `id6` anchor. The resource and anchor are present; the issue is not a missing file in this fixture.

## Root cause in epub.js 0.3.93

The upstream continuous/default view manager has an already-rendered-view branch that first scrolls to the view offset, then calls `moveTo()` using only the fragment's local iframe offset. `moveTo()` applies that local offset as a container scroll position, without adding the view's position in the whole-book flow. This can send navigation to the wrong location when the target spine item is already rendered. See epub.js 0.3.93 `src/managers/default/index.js`, `display()` and `moveTo()`.

## Fix in Litora 1.0.6

For continuous flow, Litora now navigates to the spine document without a fragment, waits for layout, finds the target anchor inside that rendered iframe, and computes the absolute scroll position from the iframe's position within the manager container plus the anchor's local position. The paginated path continues to use epub.js fragment navigation.

## Validation

- The fixture NCX target, spine resource, and `id6` anchor were checked directly in the uploaded EPUB.
- Added unit tests for the absolute coordinate calculation and zero-clamping.
- JavaScript syntax and test suite are run by `npm run check` during Windows build.
- A full Electron GUI run on the user's Windows PC is still required; no claim is made that every EPUB in existence has been manually tested.
