import type { ImportantDate, MilestoneDraft, PickerList, ToolsCommand, ToolsError, ToolsKey, ToolsValues } from './contracts';

export const toolKeys: readonly ToolsKey[] = ['milestones', 'picker'];
export const defaultPickerLists: PickerList[] = [
  { id: 'lunch', title: '午饭吃乜', options: ['食堂窗口', '面馆', '盖饭', '轻食', '校外小馆', '便利店组合'] },
  { id: 'dinner', title: '晚饭吃乜', options: ['食堂', '小炒', '汤锅', '汉堡', '面馆', '外卖'] },
  { id: 'milk-tea', title: '奶茶喝哪家', options: ['霸王茶姬', '茶百道', '喜茶', '蜜雪冰城', '奈雪', '今天不喝'] },
];

export class PersonalToolsError extends Error {
  constructor(public readonly code: ToolsError['code'], message: string) { super(message); }
}

function invalid(message: string): never { throw new PersonalToolsError('INVALID_INPUT', message); }
function checkText(value: unknown, max: number, message: string, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) invalid(message);
  return value;
}

function checkedDraft(value: MilestoneDraft): MilestoneDraft {
  if (!value || typeof value.annual !== 'boolean') invalid('重要日格式无效');
  const title = checkText(value.title, 200, '请输入 1–200 字的重要日名称');
  const note = checkText(value.note, 10000, '重要日备注最多 10000 字', true);
  if (typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) invalid('请选择有效日期');
  const instant = new Date(value.date + 'T00:00:00Z');
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value.date) invalid('请选择有效日期');
  return { title: title.trim(), date: value.date, note: note.trim(), annual: value.annual };
}

export function normalizePicker(value: unknown): PickerList[] {
  if (!Array.isArray(value)) return structuredClone(defaultPickerLists);
  if (typeof value[0] === 'string') {
    return [{ id: 'lunch', title: '午饭吃乜', options: value as string[] }, ...structuredClone(defaultPickerLists.slice(1))];
  }
  return value as PickerList[];
}

export function readToolsValues(raw: { milestones?: unknown; picker?: unknown }): ToolsValues {
  return {
    milestones: Array.isArray(raw.milestones) ? raw.milestones as ImportantDate[] : [],
    picker: normalizePicker(raw.picker),
  };
}

export function keysForCommand(command: ToolsCommand): ToolsKey[] {
  if (!command || typeof command !== 'object') return invalid('工具命令无效');
  switch (command.type) {
    case 'saveMilestone':
    case 'deleteMilestone': return ['milestones'];
    case 'createPicker':
    case 'renamePicker':
    case 'deletePicker':
    case 'addOption':
    case 'removeOption':
    case 'resetPickers':
    case 'setDrawOptions': return ['picker'];
    case 'importTools': {
      if (!command.values || typeof command.values !== 'object' || Array.isArray(command.values)) invalid('导入工具数据无效');
      const keys = Object.keys(command.values);
      if (!keys.length || keys.some(key => !toolKeys.includes(key as ToolsKey))) invalid('导入工具键无效');
      return keys as ToolsKey[];
    }
    default: return invalid('工具命令无效');
  }
}

function indexOf<T extends { id: string }>(items: T[], id: unknown): number {
  const value = checkText(id, 200, '记录 ID 无效');
  const index = items.findIndex(item => item.id === value);
  if (index < 0) throw new PersonalToolsError('NOT_FOUND', '记录已被删除，请刷新后重试');
  return index;
}

function validateImport(values: Partial<ToolsValues>): Partial<ToolsValues> {
  const keys = new Set(Object.keys(values));
  const sanitized: Partial<ToolsValues> = {};
  if (keys.has('milestones')) {
    if (!Array.isArray(values.milestones) || values.milestones.length > 500) invalid('重要日最多 500 条');
    const ids = new Set<string>();
    const milestones: ImportantDate[] = [];
    for (const item of values.milestones) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) invalid('重要日格式无效');
      const id = checkText(item.id, 200, '重要日记录 ID 无效').trim();
      if (ids.has(id)) invalid('重要日记录 ID 重复');
      ids.add(id);
      milestones.push({ id, ...checkedDraft(item) });
    }
    sanitized.milestones = milestones;
  }
  if (keys.has('picker')) {
    if (!Array.isArray(values.picker) || values.picker.length > 200) invalid('抽取项目最多 200 个');
    const ids = new Set<string>();
    const picker: PickerList[] = [];
    for (const item of values.picker) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) invalid('抽取项目格式无效');
      const id = checkText(item.id, 200, '抽取项目 ID 无效').trim();
      if (ids.has(id)) invalid('抽取项目 ID 重复');
      ids.add(id);
      const title = checkText(item.title, 500, '抽取项目名称最多 500 字', true).trim();
      if (!Array.isArray(item.options) || item.options.length > 10000) invalid('抽取选项无效');
      const options: string[] = [];
      for (const text of item.options) options.push(checkText(text, 10000, '抽取选项无效').trim());
      picker.push({ id, title, options });
    }
    sanitized.picker = picker;
  }
  return sanitized;
}

export function applyToolsCommand(values: ToolsValues, command: ToolsCommand, newId: (prefix: string) => string): Partial<ToolsValues> {
  keysForCommand(command);
  if (command.type === 'importTools') return validateImport(command.values);
  if (command.type === 'saveMilestone') {
    const draft = checkedDraft(command.draft);
    if (command.id !== undefined) {
      const index = indexOf(values.milestones, command.id);
      const milestones = values.milestones.slice();
      milestones[index] = { ...milestones[index], ...draft };
      return { milestones };
    }
    if (values.milestones.length >= 500) invalid('重要日最多 500 条');
    return { milestones: [...values.milestones, { id: newId('milestone'), ...draft }] };
  }
  if (command.type === 'deleteMilestone') {
    const index = indexOf(values.milestones, command.id);
    return { milestones: values.milestones.filter((_item, current) => current !== index) };
  }
  if (command.type === 'resetPickers') return { picker: structuredClone(defaultPickerLists) };
  const picker = values.picker.slice();
  if (command.type === 'createPicker') {
    if (picker.length >= 200) invalid('抽取项目最多 200 个');
    picker.push({ id: newId('picker'), title: checkText(command.title, 500, '请输入抽取项目名称').trim(), options: ['选项一', '选项二'] });
    return { picker };
  }
  if (command.type === 'setDrawOptions' && command.id === undefined && picker.length === 0) return { picker };
  const index = command.type === 'setDrawOptions' && command.id === undefined ? 0 : indexOf(picker, command.id);
  if (command.type === 'deletePicker') {
    picker.splice(index, 1);
    return { picker };
  }
  const item = picker[index];
  if (command.type === 'renamePicker') picker[index] = { ...item, title: checkText(command.title, 500, '抽取项目名称最多 500 字', true) };
  else if (command.type === 'setDrawOptions') picker[index] = { ...item, options: checkedDrawOptions(command.options) };
  else {
    const option = checkText(command.option, 10000, '请输入抽取选项').trim();
    const options = command.type === 'removeOption' ? item.options.filter(value => value !== command.option)
      : item.options.includes(option) ? item.options : [...item.options, option];
    if (options.length > 10000) invalid('抽取选项过多');
    picker[index] = { ...item, options };
  }
  return { picker };
}

export function checkedDrawOptions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 50) invalid('需要 2–50 个有效选项');
  return raw.map(item => checkText(item, 10000, '需要 2–50 个有效选项').trim());
}

export function pickRandomItem<T>(items: readonly T[], random = Math.random): T {
  return items[Math.floor(random() * items.length)];
}

export function actionForError(code: ToolsError['code']): ToolsError['retryAction'] {
  if (code === 'STORAGE_ERROR') return 'retry';
  if (code === 'OUTCOME_UNKNOWN') return 'verify';
  return code === 'INVALID_INPUT' ? 'edit' : 'refresh';
}
