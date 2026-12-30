export function snoozeIssue(value: string, expiresAt: string, now: number) {
  const requested = Date.parse(value + ':00+08:00');
  if (!Number.isFinite(requested)) return '请选择有效的北京时间。';
  if (now >= Date.parse(expiresAt)) return '建议已经到期，请重新载入。';
  if (requested <= now) return '稍后时间必须晚于当前时间。';
  if (requested >= Date.parse(expiresAt)) return '稍后时间必须早于此建议的到期时间。';
  return '';
}
