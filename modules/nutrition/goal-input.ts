export function finalGoal(raw: string, previous: number) {
  const parsed = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(parsed) || parsed < 1 || parsed === previous) return null;
  return parsed;
}
