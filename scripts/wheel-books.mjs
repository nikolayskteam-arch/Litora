// Synthetic books only. EPUB and PDF follow the reader smoke fixtures.
import JSZip from 'jszip';

const packed = zip => zip.generateAsync({ type: 'nodebuffer' });

async function epub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const chapters = [1,2,3,4];
  zip.file('OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">litora-test</dc:identifier><dc:title>Тест EPUB</dc:title><dc:language>ru</dc:language></metadata><manifest><item id="nav" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters.map(i => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map(i => `<itemref idref="c${i}"/>`).join('')}</spine></package>`);
  zip.file('OPS/toc.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc" id="toc"><ol>${chapters.map(i => `<li><a href="c${i}.xhtml${i === 2 ? '' : '#heading'}">Глава ${i}</a></li>`).join('')}</ol></nav></body></html>`);
  for (const i of chapters) {
    zip.file(`OPS/c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Глава ${i}</title></head><body><h1 id="heading">Глава ${i}</h1>${'<p>Длинный текст главы.</p>'.repeat(220)}</body></html>`);
  }
  return packed(zip);
}

export function pdf(count = 5) {
  const pages = Array.from({length:count}, (_,i)=>i+1);
  const items = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + count + ' /Kids [' + pages.map(i => (2*i+1) + ' 0 R').join(' ') + '] >>'];
  const font = count * 2 + 3;
  for (const index of pages) {
    const draw = `BT /F1 14 Tf 50 700 Td (Page ${index} ${index === 1 || index === 5 ? 'shared quote' : 'other'}) Tj ET`;
    items.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 ${index % 7 === 0 ? 900 : 800}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${index * 2 + 2} 0 R >>`,
      `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  }
  items.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let file = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, item] of items.entries()) {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${item}\nendobj\n`;
  }
  return Buffer.from(file + `xref\n0 ${font+1}\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10,'0') + ' 00000 n \n').join('')}trailer\n<< /Size ${font+1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`);
}

export async function fixtures() {
  const doc = new JSZip();
  doc.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  doc.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + '<w:p><w:r><w:t>Строка DOCX</w:t></w:r></w:p>'.repeat(220) + '</w:body></w:document>');
  const cbz = new JSZip();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRuQAAAAASUVORK5CYII=', 'base64');
  for (let i = 1; i <= 8; i++) cbz.file(i + '.png', png);
  const paragraphs = '<p>Длинный текст главы.</p>'.repeat(220);
  const markdown = Buffer.from('**Проверка** прокрутки.\n\n'.repeat(220));
  const html = Buffer.from('<html><body>' + paragraphs + '</body></html>');
  return {
    epub: await epub(),
    txt: Buffer.from('Длинный текст главы.\n\n'.repeat(220)),
    fb2: Buffer.from('<FictionBook><body><section>' + paragraphs + '</section></body></FictionBook>'),
    pdf: pdf(),
    cbz: await packed(cbz),
    docx: await packed(doc),
    rtf: Buffer.from('{\\rtf1\\ansi ' + 'Reader test.\\par '.repeat(220) + '}'),
    md: markdown, markdown, html, htm: html
  };
}
