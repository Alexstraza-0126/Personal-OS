type DailyReviewFacts = Awaited<ReturnType<NonNullable<Window['qishiDesktop']>['previewDailyReview']>>;

export async function readReviewWeek(selected: string, read: (date: string) => Promise<DailyReviewFacts>) {
  const origin = Date.parse(selected + 'T00:00:00Z');
  if (!Number.isFinite(origin)) throw new Error('请先选择复盘日期');
  const monday = origin - ((new Date(origin).getUTCDay() || 7) - 1) * 86400000;
  const days = await Promise.all(Array.from({ length: 7 }, async (_, index) => {
    const date = new Date(monday + index * 86400000).toISOString().slice(0, 10);
    const day = await read(date);
    if (day.date !== date) throw new Error('每日统计日期不一致，请重试');
    return day;
  }));
  const sum = (key: 'scheduledBlocks' | 'completedBlocks' | 'confirmedTasks' | 'focusSeconds') =>
    days.reduce((total, day) => total + day[key], 0);
  return {
    days,
    planned: sum('scheduledBlocks'),
    completed: sum('completedBlocks'),
    tasks: sum('confirmedTasks'),
    seconds: sum('focusSeconds'),
    recordedDays: days.filter(day => day.focusSeconds > 0 || day.hasFocusRecord).length,
  };
}

/** Keep weekly preview metadata out of both the daily summary and the save guard. */
export function dailyReviewFacts(preview: DailyReviewFacts) {
  const { date, scheduledBlocks, completedBlocks, addedBlocks, planSource, capturedAt,
    confirmedTasks, focusSeconds, missingExecutionData } = preview;
  return { date, scheduledBlocks, completedBlocks, addedBlocks, planSource, capturedAt,
    confirmedTasks, focusSeconds, missingExecutionData };
}
