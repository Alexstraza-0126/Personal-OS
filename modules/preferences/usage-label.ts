import type { MemoryRecord } from './types';

export function usageLabel(record: MemoryRecord, globalEnabled: boolean) {
  const status = !globalEnabled ? '总开关已关闭，此偏好未生效。' : !record.enabled ? '此条已禁用。' : '';
  const usage = record.category === 'schedule_preference' ? '启用时可补充未指定的规划时段。'
    : record.category === 'interaction_preference'
      ? '启用后普通聊天和模型解读会参考回复详略。本地日程列表会调整条数，排期说明会调整长度，固定提示保持原文。'
      : '专注时长不会自动改写排期或任务工作量。';
  return status + usage;
}
