/**
 * epub.js continuous manager owns the scroll container for EPUB reading.
 * Keep the manager stable so changing between paginated and continuous modes
 * only changes flow, not the manager implementation.
 */
export function getEpubRenderOptions(readingMode = "continuous") {
  const paginated = readingMode === "pages";
  return {
    width: "100%",
    height: "100%",
    flow: paginated ? "paginated" : "scrolled-continuous",
    manager: "continuous",
    spread: "none",
    allowScriptedContent: false
  };
}
