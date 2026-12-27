function blobToDataUrl(blob) {
  if (blob.size > 1_490_000) return Promise.resolve('');
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать изображение'));
    reader.readAsDataURL(blob);
  });
}

export async function coverThumbnail(blob) {
  // Limit both the pixel dimensions and the amount of data sent with the library.
  if (!blob.size || blob.size > 24 * 1024 * 1024) return '';
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1,384 / bitmap.width,512 / bitmap.height);
    if (scale === 1 && blob.size < 180000) return blobToDataUrl(blob);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/webp',.84);
  } catch { return blobToDataUrl(blob); }
  finally { bitmap?.close(); }
}

export function countWords(text) {
  const pattern = /[\p{L}\p{N}]+/gu;
  let count = 0;
  while (pattern.test(text || '')) count++;
  return count;
}
