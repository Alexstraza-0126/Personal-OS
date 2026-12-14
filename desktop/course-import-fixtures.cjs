// Synthetic, reproducible files only. No user timetable or credentials are read.
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const { createCanvas } = require('@napi-rs/canvas');

function pdfDocument(pages, jpeg) {
  const objects = [], add = value => (objects.push(Buffer.isBuffer(value) ? value : Buffer.from(value)), objects.length);
  const stream = (data, extra = '') => Buffer.concat([Buffer.from(`<< /Length ${data.length} ${extra} >>\nstream\n`), data, Buffer.from('\nendstream')]);
  add('<< /Type /Catalog /Pages 2 0 R >>'); add(''); add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const imageId = jpeg ? add(stream(jpeg, '/Type /XObject /Subtype /Image /Width 1800 /Height 750 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode')) : null;
  const ids = pages.map(content => {
    const contentId = add(stream(Buffer.from(content)));
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 375] /Resources << /Font << /F1 3 0 R >> ${imageId ? `/XObject << /Image ${imageId} 0 R >>` : ''} >> /Contents ${contentId} 0 R >>`);
  });
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${ids.map(id => `${id} 0 R`).join(' ')}] /Count ${ids.length} >>`);
  const pieces = [Buffer.from('%PDF-1.4\n')], offsets = [0]; let length = pieces[0].length;
  objects.forEach((object, i) => { offsets.push(length); const block = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]); pieces.push(block); length += block.length; });
  pieces.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(pieces);
}
function createFixtures(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const write = (name, data) => { const filename = path.join(directory, name); fs.writeFileSync(filename, data); return filename; };
  const columns = ['Course', 'Teacher', 'Day', 'Period', 'Room', 'Weeks'];
  const records = [['Synthetic Algebra', 'Lin', '1', '1-2', 'A101', '1-16(odd)'], ['Synthetic Algebra', 'Lin', '3', '3-4', 'B202', '2-16(even)']];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([columns, ...records]), 'List');
  const grid = XLSX.utils.aoa_to_sheet([['Period', 'Monday', 'Tuesday'], ['5', 'Merged Lab\nTeacher: Chen\nRoom: C303\nWeeks: 1-8', ''], ['6', '', '']]);
  grid['!merges'] = [{ s: { r: 1, c: 1 }, e: { r: 2, c: 1 } }];
  XLSX.utils.book_append_sheet(book, grid, 'Grid');
  const xlsx = write('synthetic.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  const xls = write('synthetic.xls', XLSX.write(book, { type: 'buffer', bookType: 'biff8' }));
  const csv = write('synthetic.csv', '\uFEFF' + [columns, ...records].map(row => row.join(';')).join('\r\n'));
  // GB18030 bytes for 合成课程, plus ASCII data. Generated constant is intentionally synthetic.
  const gb = write('synthetic-gb18030.csv', Buffer.concat([Buffer.from(columns.join(',') + '\r\n'), Buffer.from('bacfb3c9bfceb3cc', 'hex'), Buffer.from(',Li,2,1-2,A101,1-8\r\n')]));
  const custom = write('custom-headers.csv', 'Title,Professor,Weekday,Session,Building,TeachingWeeks\nCustom Field,Lin,2,3-4,D404,1-12');
  const textRow = (values, y) => values.map((value, i) => `BT /F1 15 Tf 1 0 0 1 ${[35, 265, 410, 490, 610, 725][i]} ${y} Tm (${value.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
  const pdf = write('text.pdf', pdfDocument([textRow(columns, 320) + '\n' + textRow(['PDF Physics', 'Zhao', '2', '5-6', 'P201', '1-16'], 270), textRow(columns, 320) + '\n' + textRow(['PDF History', 'Liu', '4', '7-8', 'P202', '1-16'], 270)]));
  const canvas = createCanvas(1800, 750), context = canvas.getContext('2d');
  context.fillStyle = 'white'; context.fillRect(0, 0, 1800, 750);
  const imageRows = [columns, ['Image Chemistry', 'Wu', '5', '1-2', 'I301', '1-16'], ['Image Biology', 'Wu', '6', '3-4', 'I302', '1-16']];
  const xs = [40, 515, 795, 960, 1195, 1430, 1760];
  context.strokeStyle = '#aab1b8'; context.lineWidth = 2;
  for (const x of xs) { context.beginPath(); context.moveTo(x - 10, 70); context.lineTo(x - 10, 400); context.stroke(); }
  for (const y of [70, 180, 290, 400]) { context.beginPath(); context.moveTo(30, y); context.lineTo(1750, y); context.stroke(); }
  context.fillStyle = '#111'; context.font = '34px Arial';
  imageRows.forEach((row, r) => row.forEach((value, c) => context.fillText(value, xs[c] + 8, 135 + r * 110)));
  const png = write('image.png', canvas.toBuffer('image/png')), jpg = write('image.jpg', canvas.toBuffer('image/jpeg'));
  const jpeg = write('image.jpeg', canvas.toBuffer('image/jpeg'));
  const scan = write('scanned.pdf', pdfDocument(['q 900 0 0 375 0 0 cm /Image Do Q'], canvas.toBuffer('image/jpeg')));
  const chinese = createCanvas(1800, 750), cn = chinese.getContext('2d');
  cn.fillStyle = '#fff'; cn.fillRect(0, 0, 1800, 750); cn.fillStyle = '#111'; cn.font = '38px "Microsoft YaHei"';
  [['课程名称', '教师', '星期', '节次', '教室', '周次'], ['合成数学', '李明', '1', '1-2', 'A101', '1-16']].forEach((row, r) => row.forEach((value, c) => cn.fillText(value, xs[c] + 8, 135 + r * 110)));
  const chinesePng = write('chinese.png', chinese.toBuffer('image/png'));
  return { xlsx, xls, csv, gb, custom, pdf, png, jpg, jpeg, scan, chinesePng };
}
module.exports = { createFixtures };
if (require.main === module) console.log(JSON.stringify(createFixtures(path.resolve(__dirname, '../work/course-import/fixtures')), null, 2));
