/**
 * epub.js renders each spine section in a separate iframe. Wheel events do not
 * reliably bubble out of nested browsing contexts, so the parent continuous
 * manager never receives the user's wheel input when the pointer is over text.
 * Forward wheel deltas from each rendered iframe to the manager scroll container.
 */
import { isEpubPaginatedFlow } from './epub-navigation.js';

const attachedDocuments = new WeakMap();

export function attachEpubWheelForwarding(rendition, view, getSettings = () => ({}), onUserScroll = () => {}) {
  const doc = view?.contents?.document || view?.iframe?.contentDocument;
  if (!doc || typeof doc.addEventListener !== 'function') return false;
  if (attachedDocuments.has(doc)) return true;
  const onUserInteraction = () => onUserScroll?.();
  const handler = event => {
    if (event.ctrlKey) return;
    const manager = rendition?.manager;
    const container = manager?.container;
    if (!container) return;
    const flow = rendition?.settings?.flow || manager.settings?.flow;
    const horizontal = isEpubPaginatedFlow(flow, manager.isPaginated) &&
      (flow === 'paginated' || manager.settings?.axis === 'horizontal');
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2
      ? Math.max(1, horizontal ? container.clientWidth : container.clientHeight) : 1;
    const dx = (Number(event.deltaX) || 0) * unit;
    const dy = (Number(event.deltaY) || 0) * unit;
    if (dx === 0 && dy === 0) return;
    onUserInteraction();
    const settings = getSettings?.() || {};
    const requestedSpeed = Number(settings.scrollSpeed);
    const speed = Number.isFinite(requestedSpeed) ? Math.max(.25, Math.min(3, requestedSpeed)) : 1;
    event.preventDefault?.();
    if (horizontal) {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      container.scrollBy({ left:delta * speed, behavior:'instant' });
    } else container.scrollBy({ left:dx * speed, top:dy * speed, behavior:'instant' });
  };
  doc.addEventListener('wheel', handler, { passive:false });
  doc.addEventListener('pointerdown', onUserInteraction, { passive:true });
  doc.addEventListener('touchstart', onUserInteraction, { passive:true });
  attachedDocuments.set(doc, { wheel:handler, interaction:onUserInteraction });
  return true;
}

export function detachEpubWheelForwarding(view) {
  const doc = view?.contents?.document || view?.iframe?.contentDocument;
  const attached = doc && attachedDocuments.get(doc);
  if (!attached) return false;
  doc.removeEventListener('wheel', attached.wheel);
  doc.removeEventListener('pointerdown', attached.interaction);
  doc.removeEventListener('touchstart', attached.interaction);
  attachedDocuments.delete(doc);
  return true;
}
