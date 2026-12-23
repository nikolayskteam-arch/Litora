// IPC normally gives the renderer its own buffer. A view into a larger
// allocation must never expose or detach the bytes outside the book.
export function bookBuffer(bytes) {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes.buffer;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export function decodeTextBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try { return new TextDecoder('utf-8', { fatal:true }).decode(bytes); }
  catch {
    try { return new TextDecoder('windows-1251').decode(bytes); }
    catch { return new TextDecoder().decode(bytes); }
  }
}
