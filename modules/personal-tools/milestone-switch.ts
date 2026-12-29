export function canSwitchMilestone(dirty: boolean, confirmDiscard: (message: string) => boolean) {
  return !dirty || confirmDiscard('当前重要日有未保存的修改。确定将放弃修改，取消可继续编辑。');
}
