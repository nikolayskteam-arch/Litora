export function rtfEncoding(codePage) {
  return ({ 65001:'utf-8', 932:'shift_jis', 936:'gbk', 949:'euc-kr', 950:'big5', 874:'windows-874' })[codePage] || `windows-${codePage}`;
}

export function decodeRtfSource(bytes) {
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const codePage = Number(/\\ansicpg(\d+)/i.exec(header)?.[1] || 1252);
  try { return new TextDecoder(rtfEncoding(codePage)).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}
