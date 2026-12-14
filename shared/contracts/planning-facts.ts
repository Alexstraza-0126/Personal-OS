export type PlanningFactsQuery = Readonly<{
  requiredContext: readonly ('calendar' | 'tasks')[];
  selectedTaskIds: readonly string[];
}>;

export type PlanningFactTool = Readonly<{
  id: string;
  permission: 'read';
  context: PlanningFactsQuery['requiredContext'][number];
}>;

// Read related facts together so the existing adapter can check one Calendar revision.
export function bindPlanningFacts<T>(tools: readonly PlanningFactTool[], read: (query: PlanningFactsQuery) => Promise<T>) {
  const contexts = new Set<string>();
  const ids = new Set<string>();
  for (const tool of tools) {
    if (tool.permission !== 'read' || ids.has(tool.id) || contexts.has(tool.context)) throw Error('规划事实工具注册无效');
    contexts.add(tool.context); ids.add(tool.id);
  }
  return (query: PlanningFactsQuery) => {
    if (!query || !Array.isArray(query.requiredContext) || !query.requiredContext.length ||
        !query.requiredContext.every(key => contexts.has(key)) || !Array.isArray(query.selectedTaskIds) ||
        !query.selectedTaskIds.every(id => typeof id === 'string' && id.length > 0)) throw Error('读取范围无效');
    return read({requiredContext: [...query.requiredContext], selectedTaskIds: [...query.selectedTaskIds]});
  };
}
