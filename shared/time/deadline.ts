export function normalizeZonedTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) {
    throw new Error('截止和时钟必须是明确且含时区的 ISO 时间');
  }
  const date = value.slice(0, 10);
  const midnight = Date.parse(`${date}T00:00:00.000Z`);
  const instant = Date.parse(value);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date || !Number.isFinite(instant)) {
    throw new Error('截止或时钟日期无效');
  }
  const normalized = new Date(instant).toISOString();
  if (normalized.length !== 24) throw new Error('截止或时钟日期超出支持范围');
  return normalized;
}
