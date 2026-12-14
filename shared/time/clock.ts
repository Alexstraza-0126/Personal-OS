export type Clock = Readonly<{ now: () => Date }>;

export function shanghaiClock(now = new Date()) {
  const value = new Date(now.getTime() + 8 * 3600000);
  return {
    date: value.toISOString().slice(0, 10),
    time: value.toISOString().slice(11, 19),
    weekday: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][value.getUTCDay()],
  };
}
