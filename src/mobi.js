import { bookBuffer } from './text-decoding.js';

// Takes ownership of the book bytes. The result contains Blobs, so no worker
// or parser state has to stay alive while the reader displays illustrations.
export async function loadMobi(bytes, signal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./mobi-worker.js', import.meta.url), {type:'module'});
  let timer, abort;
  try {
    return await new Promise((resolve, reject) => {
      const fail = message => reject(new Error(message));
      timer = setTimeout(() => fail('Превышено время открытия MOBI'), 30000);
      abort = () => fail('Чтение MOBI отменено');
      signal.addEventListener('abort', abort, {once:true});
      worker.onerror = worker.onmessageerror = () => fail('Ошибка запуска обработчика MOBI');
      worker.onmessage = ({ data }) => data.error ? fail(data.error) : resolve(data);
      const buffer = bookBuffer(bytes);
      worker.postMessage(new Uint8Array(buffer), [buffer]);
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}
