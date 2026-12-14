const { createHash } = require('node:crypto');
const { zipSync, strToU8 } = require('fflate');

function rc4(key, input) {
  const state = Array.from({ length: 256 }, (_, i) => i); let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + state[i] + key[i % key.length]) % 256; [state[i], state[j]] = [state[j], state[i]]; }
  let i = 0; j = 0;
  return Buffer.from(input.map(byte => { i = (i + 1) % 256; j = (j + state[i]) % 256; [state[i], state[j]] = [state[j], state[i]]; return byte ^ state[(state[i] + state[j]) % 256]; }));
}
const md5 = bytes => createHash('md5').update(bytes).digest();

/** Small real PDF with exact xref offsets; optional Standard R2 password encryption. */
function pdfFixture(texts = ['First page text', 'Second page text'], encrypted = false) {
  const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
  const pad = word => Buffer.concat([Buffer.from(word), padding]).subarray(0, 32);
  const id = Buffer.from('0123456789abcdef0123456789abcdef', 'hex'), permissions = Buffer.alloc(4); permissions.writeInt32LE(-4);
  const owner = rc4(md5(pad('owner')).subarray(0, 5), pad('secret'));
  const key = md5(Buffer.concat([pad('secret'), owner, permissions, id])).subarray(0, 5), user = rc4(key, padding);
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const text of texts) {
    const pageId = objects.length + 1, streamId = pageId + 1; kids.push(`${pageId} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`);
    let content = Buffer.from(`BT /F1 12 Tf 72 720 Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`, 'latin1');
    if (encrypted) {
      const salt = Buffer.from([streamId & 255, (streamId >> 8) & 255, (streamId >> 16) & 255, 0, 0]);
      content = rc4(md5(Buffer.concat([key, salt])).subarray(0, 10), content);
    }
    objects.push(Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream')]));
  }
  objects[1] = `<< /Type /Pages /Count ${texts.length} /Kids [${kids.join(' ')}] >>`;
  let extra = '';
  if (encrypted) {
    objects.push(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -4 >>`);
    extra = `/Encrypt ${objects.length} 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]`;
  } else { objects.push('<< /Title (Parser fixture title) >>'); extra = `/Info ${objects.length} 0 R`; }
  const pieces = [Buffer.from('%PDF-1.4\n')], offsets = [0]; let length = pieces[0].length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const bytes = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.isBuffer(object) ? object : Buffer.from(object), Buffer.from('\nendobj\n')]);
    pieces.push(bytes); length += bytes.length;
  });
  pieces.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extra} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(pieces);
}
function officeZip(entries) { return Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(text)])))); }
function docxFixture() {
  return officeZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'docProps/core.xml': '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>半导体笔记</dc:title></cp:coreProperties>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第一段：</w:t></w:r><w:r><w:t>半导体 &amp; 电路</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t><w:tab/><w:t>重点</w:t><w:br/><w:t>换行</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格文字</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  });
}
function pptxFixture() {
  const slide = text => `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return officeZip({
    'ppt/presentation.xml': '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slide('第二张：总结'),
    'ppt/slides/slide2.xml': slide('第一张：能带理论'),
  });
}
module.exports = { pdfFixture, docxFixture, pptxFixture, officeZip };
