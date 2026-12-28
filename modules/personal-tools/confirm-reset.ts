export function confirmPickerReset(count: number, confirm: (message: string) => boolean, reset: () => void) {
  if (confirm(`恢复示例会替换全部 ${count} 个抽取项目及其候选项，包括自建项目。此操作无法撤销，确定继续吗？`)) reset();
}
