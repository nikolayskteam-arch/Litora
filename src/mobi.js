export function loadMobi(bytes, signal) {
  const worker = new Worker(new URL('./mobi-worker.js', import.meta.url), {type:'module'});
  return new Promise((resolve, reject) => {
    const fail = message => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('Превышено время открытия MOBI'), 30000);
    signal.addEventListener('abort', () => fail('Чтение MOBI отменено'), {once:true});
    worker.onerror = () => fail('Ошибка запуска обработчика MOBI');
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.error) return fail(data.error);
      resolve(data);
    };
    worker.postMessage(bytes);
  });
}
