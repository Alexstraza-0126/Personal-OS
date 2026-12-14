// 国办发明电〔2025〕7号。学校调课不等同于社会调休，标记不改变课程。
export const holidaySource = 'https://www.beijing.gov.cn/cs/gncs/zcwj/202603/t20260327_4568275.html';
export const holidayPeriods = [
  { name: '元旦', start: '2026-01-01', end: '2026-01-03' },
  { name: '春节', start: '2026-02-15', end: '2026-02-23' },
  { name: '清明节', start: '2026-04-04', end: '2026-04-06' },
  { name: '劳动节', start: '2026-05-01', end: '2026-05-05' },
  { name: '端午节', start: '2026-06-19', end: '2026-06-21' },
  { name: '中秋节', start: '2026-09-25', end: '2026-09-27' },
  { name: '国庆节', start: '2026-10-01', end: '2026-10-07' },
];
const workdays = ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10'];
export function holidayForDate(date: string) {
  if (!date.startsWith('2026-')) return null;
  if (workdays.includes(date)) return { name: '调休上班', work: true };
  const holiday = holidayPeriods.find((item) => date >= item.start && date <= item.end);
  return holiday ? { name: holiday.name, work: false } : null;
}
