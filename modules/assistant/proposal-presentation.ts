export type ProposalFeedback = Readonly<{ invalid: boolean; title: string; message: string; hint: string }>;

/** Presentation of existing validation errors only; does not read data or decide validity. */
export function proposalFeedback(error: string, canContinue = false): ProposalFeedback | null {
  if (!error) return null;
  const replan = (message: string): ProposalFeedback => ({ invalid: true, title: '需要重新规划', message,
    hint: canContinue ? '原任务和要求已保留。直接补充要调整的条件，或回复“重新生成”，即可重新读取事实并生成草案。'
      : '取消此草案后，重新发送规划请求。已保存的安排保持不变。' });
  if (/Memory|偏好/i.test(error) && /变化|修改|删除|关闭|校验|依据|版本|无效|重新规划/.test(error)) {
    return replan('你确认保存的偏好已变化、关闭或无法核验，此草案已失效。');
  }
  if (/任务.*(?:变化|不存在|已删除)/.test(error)) {
    return replan('任务信息已变化，此草案已失效。');
  }
  if (/日程|日历/.test(error) && /变化|版本|重新规划|重新生成/.test(error)) {
    return replan('日程信息已变化，此草案已失效。');
  }
  if (/草案.*(?:已失效|已过期|不存在|已处理|版本|依据|校验)/.test(error)) {
    return replan('此草案已失效，无法继续确认。');
  }
  return { invalid: false, title: '暂未保存', message: error, hint: '请处理提示后重试，或取消此草案。' };
}
