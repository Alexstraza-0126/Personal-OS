import { readPeriodMap } from './domain.mjs';

export const periodKey = 'qishi.calendar.period-presets.v1';
export type PeriodPreset = { name: string; periodMap: string };

export function checkedPreset(input: unknown): PeriodPreset {
  if (!input || typeof input !== 'object') throw new Error('无效的节次模板');
  const { name, periodMap } = input as Partial<PeriodPreset>;
  if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new Error('模板名称须为 1 至 60 字');
  if (typeof periodMap !== 'string') throw new Error('节次时间表无效');
  readPeriodMap(periodMap);
  return { name: name.trim(), periodMap };
}

export function decodePresets(raw: string | null) {
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error('本地模板列表格式无效');
  const items = value.map(checkedPreset);
  if (new Set(items.map(item => item.name)).size !== items.length) throw new Error('模板名称重复');
  return items;
}

export function decodeBackup(raw: string) {
  const data = JSON.parse(raw);
  if (data?.version !== 1) throw new Error('不支持的节次模板版本');
  return checkedPreset(data.template);
}
