// Keep references until the IPC boundary takes its snapshot. A save is
// acknowledged only for the exact revision sent, never for a newer edit.
export function createSaveQueue(send, context) {
  const dirty = new Map(), covers = new Map();
  let active, pending = false;
  function mark(book) {
    if (book) dirty.set(book.id, { book });
  }
  async function drain() {
    try {
      while (pending) {
        pending = false;
        const batch = [...dirty.values()];
        const { generation, settings } = context();
        const books = batch.map(({book}) => {
          const copy = { ...book };
          if (covers.get(book.id) === book.coverDataUrl) delete copy.coverDataUrl;
          return copy;
        });
        if (await send({ generation, settings, books }) === false) {
          throw new Error('Библиотека изменилась во время импорта. Сохранение отменено, чтобы не перезаписать новые данные.');
        }
        if (context().generation !== generation) continue;
        batch.forEach((revision, i) => {
          const { id, coverDataUrl } = books[i];
          if (coverDataUrl !== undefined) covers.set(id, coverDataUrl);
          if (dirty.get(id) === revision) dirty.delete(id);
        });
      }
    } finally { active = null; }
  }
  return {
    mark,
    flush(book) {
      mark(book);
      pending = true;
      if (!active) active = Promise.resolve().then(drain);
      return active;
    },
    forget(id) { dirty.delete(id); covers.delete(id); },
    reset() { dirty.clear(); covers.clear(); pending = false; }
  };
}
