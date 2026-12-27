import { level } from '../motion.js';
import { readingPaused, state } from './state.js';

let active;

function cleanup(session) {
  if (active !== session) return;
  active = null;
  const root = document.documentElement;
  delete root.dataset.chapter;
  root.style.removeProperty('--chapter-opacity');
}

export function stopChapterTransition(cancelMove = true) {
  if (!active) return;
  active.cancelled = cancelMove;
  active.transition.skipTransition();
  cleanup(active);
}

function capture(root) {
  const session = { request:0, cancelled:false };
  root.dataset.chapter = 'capture';
  try {
    // Capture only the OLD viewport. Keep the live reader available to
    // wheel events, caret hit testing and epub.js during layout.
    session.transition = document.startViewTransition(() => {
      if (active === session) root.dataset.chapter = 'hold';
    });
  } catch {
    delete root.dataset.chapter;
    return null;
  }
  active = session;
  const finish = () => cleanup(session);
  session.transition.finished.then(finish,finish);
  return session;
}

export async function transitionChapter(move) {
  if (level() === 'off' || !state.ready || !document.startViewTransition) return move(false);
  const root = document.documentElement;
  const sequence = state.openSequence;
  // A second chapter click during layout keeps the original snapshot.
  if (root.dataset.chapter === 'reveal') stopChapterTransition();
  const session = active || capture(root);
  if (!session) return move(false);
  const request = ++session.request;
  try {
    // Never block Chromium's snapshot callback on EPUB animation frames.
    await session.transition.ready.catch(() => {});
    if (session.cancelled || request !== session.request || sequence !== state.openSequence || readingPaused()) return;
    return await move(active === session);
  } finally {
    if (active === session && request === session.request) {
      const opacity = getComputedStyle(root,'::view-transition-old(litora-page)').opacity;
      root.style.setProperty('--chapter-opacity',opacity);
      root.dataset.chapter = 'reveal';
    }
  }
}
