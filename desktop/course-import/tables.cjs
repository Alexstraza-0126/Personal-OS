const { randomUUID } = require('node:crypto');
const { parseDay, parsePeriodRange } = require('./domain.mjs');

const aliases = {
  name: ['课程', '课程名称', '课程名', '科目', '科目名称', 'course', 'subject', 'name'],
  teacher: ['教师', '任课教师', '教师姓名', '授课教师', 'teacher', 'instructor'],
  day: ['星期', '周几', '上课星期', 'weekday', 'day'],
  periods: ['节次', '节数', '上课节次', 'period', 'periods', 'section'],
  startPeriod: ['开始节次', '开始节', '起始节', 'startperiod'],
  endPeriod: ['结束节次', '结束节', '终止节', 'endperiod'],
  location: ['教室', '上课地点', '地点', '教学地点', 'room', 'location'],
  weeksText: ['周次', '教学周', '上课周次', '周数', 'weeks', 'week'],
  code: ['课程代码', '课程编号', '课程号', 'code'],
};
const headerKey = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[\s:：()（）]/g, '');
const linesOf = text => String(text).split(/\r?\n|[;；]/).map(line => line.trim()).filter(Boolean);

function cellFields(text) {
  const lines = linesOf(text), fields = { name: '', teacher: '', location: '', weeksText: '' };
  const patterns = { teacher: /^(?:教师|老师|teacher)\s*[:：]\s*(.+)$/i, location: /^(?:教室|地点|room|location)\s*[:：]\s*(.+)$/i,
    name: /^(?:课程|课程名称|course|subject)\s*[:：]\s*(.+)$/i, weeksText: /^(?:周次|教学周|weeks?)\s*[:：]\s*(.+)$/i };
  for (const line of lines) {
    let matched = false;
    for (const [key, pattern] of Object.entries(patterns)) {
      const match = line.match(pattern);
      if (match) { fields[key] = match[1]; matched = true; break; }
    }
    if (matched) continue;
    const weeks = line.match(/(?:第\s*)?\d{1,2}\s*[-–—~～至]\s*\d{1,2}(?:[、,，]\s*\d{1,2}(?:[-–—~～至]\d{1,2})?)*\s*周\s*(?:[（(]?[单双][周）)]*)?/);
    if (weeks) { fields.weeksText = weeks[0]; continue; }
    if (!fields.name) fields.name = line;
    else if (!fields.location && /教室|楼|馆|room|[A-Z]-?\d{2,4}/i.test(line)) fields.location = line;
    else if (!fields.teacher && /老师$|教师$/.test(line)) fields.teacher = line.replace(/老师$|教师$/, '');
  }
  return fields;
}

function candidate(fields, source, raw, confidence = 0.9) {
  return { id: randomUUID(), name: '', teacher: '', location: '', code: '', day: '', startPeriod: '', endPeriod: '', weeksText: '',
    selected: true, updateTargetId: '', ...fields, source, raw: String(raw).slice(0, 5000), confidence };
}

function parseTable(table, customHeaders = {}) {
  const rows = table.rows.map(row => row.map(value => String(value ?? '').trim())), result = [], base = table.source;
  const merged = table.merges ?? [];
  let headerIndex = -1, mapping = {};
  for (let index = 0; index < Math.min(rows.length, 50); index++) {
    const current = {};
    for (const [field, values] of Object.entries(aliases)) {
      const names = [customHeaders[field], ...values].filter(Boolean).map(headerKey);
      const column = rows[index].findIndex(cell => names.includes(headerKey(cell)));
      if (column >= 0) current[field] = column;
    }
    if (current.name !== undefined && Object.keys(current).length >= 2) { headerIndex = index; mapping = current; break; }
  }
  if (headerIndex >= 0) {
    const value = (r, c) => {
      const range = merged.find(merge => merge.s.r <= r && r <= merge.e.r && merge.s.c <= c && c <= merge.e.c);
      return range ? rows[range.s.r]?.[range.s.c] ?? '' : rows[r]?.[c] ?? '';
    };
    for (let r = headerIndex + 1; r < rows.length; r++) {
      if (!rows[r].some(Boolean)) continue;
      const fields = Object.fromEntries(Object.entries(mapping).map(([field, column]) => [field, value(r, column)]));
      const periods = parsePeriodRange(fields.periods ?? '');
      if (periods) [fields.startPeriod, fields.endPeriod] = periods;
      const days = String(fields.day ?? '').split(/[、,，/]/).map(part => parseDay(part.trim()));
      for (const day of days.length && days.every(Boolean) ? days : [fields.day ?? '']) {
        result.push(candidate({ ...fields, day }, { ...base, row: r + 1 }, rows[r].join(' | '), table.confidence));
      }
    }
    return { rows: result, headers: rows[headerIndex], layout: '字段表' };
  }
  const dayHeader = rows.findIndex(row => row.filter(cell => /星期|周[一二三四五六日天]|mon|tue|wed|thu|fri|sat|sun/i.test(cell) && parseDay(cell)).length >= 2);
  if (dayHeader >= 0) {
    const days = rows[dayHeader].map(cell => parseDay(cell));
    const periodRows = rows.map((row, r) => r > dayHeader ? row.slice(0, Math.max(1, days.findIndex(Boolean))).map(parsePeriodRange).find(Boolean) : null);
    const consumed = new Set();
    for (let r = dayHeader + 1; r < rows.length; r++) {
      for (let c = 0; c < days.length; c++) {
        if (!days[c] || !rows[r]?.[c] || consumed.has(`${r}:${c}`)) continue;
        const merge = merged.find(range => range.s.r === r && range.s.c === c);
        if (merge) for (let y = r; y <= merge.e.r; y++) for (let x = c; x <= merge.e.c; x++) consumed.add(`${y}:${x}`);
        const first = periodRows[r], last = periodRows[merge?.e.r ?? r] ?? first;
        // A horizontal merged course explicitly spans the corresponding weekday columns.
        for (let x = c; x <= (merge?.e.c ?? c); x++) {
          if (!days[x]) continue;
          const chunks = rows[r][c].split(/\n\s*\n|\n[-=]{3,}\n/).filter(Boolean);
          for (const chunk of chunks) result.push(candidate({ ...cellFields(chunk), day: days[x], startPeriod: first?.[0] ?? '', endPeriod: last?.[1] ?? '' },
            { ...base, row: r + 1 }, chunk, table.confidence ?? 0.75));
        }
      }
    }
    return { rows: result, headers: rows[dayHeader], layout: '周网格' };
  }
  return { rows: [], headers: rows.slice(0, 5).flat().filter(Boolean).slice(0, 40), layout: '待映射', warning: '未识别列标题或星期网格，请设置字段映射后重新解析，或从原文补录' };
}

function spatialTable(tokens, source, confidence = 0.8) {
  if (!tokens.length) return { rows: [], source, confidence };
  const lines = [];
  for (const token of [...tokens].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let line = lines.find(item => Math.abs(item.y - token.y) < Math.max(4, token.h * 0.6));
    if (!line) { line = { y: token.y, tokens: [] }; lines.push(line); }
    line.tokens.push(token);
  }
  lines.sort((a, b) => a.y - b.y);
  for (const line of lines) line.tokens.sort((a, b) => a.x - b.x);
  // Use header positions as column boundaries, keeping wrapped text within its cell.
  const header = lines.find(line => line.tokens.filter(token => Object.values(aliases).flat().includes(headerKey(token.text))).length >= 3)
    ?? lines.find(line => line.tokens.filter(token => /星期|周[一二三四五六日天]|mon|tue|wed|thu|fri|sat|sun/i.test(token.text) && parseDay(token.text)).length >= 2);
  if (!header) return { rows: lines.map(line => line.tokens.map(token => token.text).join(' ').split(/\s*\|\s*|\t|\s{3,}/)), source, confidence };
  const anchors = header.tokens.map(token => token.x);
  const matrix = lines.filter(line => line.y >= header.y).map(line => {
    const cells = anchors.map(() => '');
    for (const token of line.tokens) {
      let index = 0;
      for (let i = 1; i < anchors.length; i++) if (token.x >= anchors[i] - 8) index = i;
      cells[index] += (cells[index] ? ' ' : '') + token.text;
    }
    return cells;
  });
  const grid = header.tokens.some(token => /星期|周[一二三四五六日天]|monday/i.test(token.text));
  if (grid) {
    const combined = [matrix[0]];
    for (const row of matrix.slice(1)) {
      if (parsePeriodRange(row[0]) || combined.length === 1) combined.push(row);
      else row.forEach((cell, c) => { if (cell) combined[combined.length - 1][c] += '\n' + cell; });
    }
    return { rows: combined, source, confidence };
  }
  return { rows: matrix, source, confidence };
}

module.exports = { parseTable, spatialTable, candidate, aliases };
