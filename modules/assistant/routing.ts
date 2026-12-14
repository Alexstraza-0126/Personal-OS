// Only complete, unambiguous requests for a saved task take the local planner shortcut.
export function needsInterpretation(
  text: string, intent: string, hasDialogue: boolean,
  tasks: readonly { title: string }[], leavePlanning: boolean,
): boolean {
  if (leavePlanning || intent === 'query' || intent === 'cancel' || (hasDialogue && intent === 'revise')) return false;
  if (intent !== 'plan') return true;
  const goal = text.trim().replace(/^(?:帮我|请)?安排(?:明天|后天|今天)?(?:晚上|上午|下午)?(?:完成)?/, '');
  if (goal === text.trim()) return true;
  return !tasks.some(({ title }) => title && goal.startsWith(title)
    && /^(?:[，, ]*(?:大概|大约|约)?[半一二两三四五六七八九十\d]+(?:小时|分钟))?[。！! ]*$/.test(goal.slice(title.length)));
}
