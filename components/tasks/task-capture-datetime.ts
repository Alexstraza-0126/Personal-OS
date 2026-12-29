const BEIJING_OFFSET_MS = 8 * 3600000;
const ISO_ZONED_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const DATETIME_LOCAL =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/;

export const BEIJING_DATETIME_LOCAL_MIN = '2000-01-01T00:00';
export const BEIJING_DATETIME_LOCAL_MAX = '9999-12-31T23:59';

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

export function formatBeijingDatetimeLocal(dueAt: string | null | undefined): string {
  if (typeof dueAt !== 'string' || !dueAt) return '';
  const match = ISO_ZONED_TIMESTAMP.exec(dueAt);
  if (!match) return '';
  const sourceYear = Number(match[1]);
  const sourceMonth = Number(match[2]);
  const sourceDay = Number(match[3]);
  if (!isValidCalendarDate(sourceYear, sourceMonth, sourceDay)) return '';
  const instant = Date.parse(dueAt);
  if (!Number.isFinite(instant)) return '';
  const shifted = new Date(instant + BEIJING_OFFSET_MS);
  if (!Number.isFinite(shifted.getTime())) return '';
  const year = shifted.getUTCFullYear();
  if (year < 1 || year > 9999) return '';
  return `${pad(year, 4)}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

export function parseBeijingDatetimeLocal(raw: string): string | null | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw === '') return null;
  const match = DATETIME_LOCAL.exec(raw);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || year > 9999 || !isValidCalendarDate(year, month, day)) return undefined;
  const second = match[6] ?? '00';
  const fraction = match[7] ? `.${match[7]}` : '';
  const normalized = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${second}${fraction}+08:00`;
  return Number.isFinite(Date.parse(normalized)) ? normalized : undefined;
}
