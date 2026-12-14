const keys: Record<string, string> = { annotations: 'annotations', events: 'events', picker: 'picker', courses: 'courses', materials: 'materials', materialCollections: 'material-collections', milestones: 'milestones', meals: 'meals', nutritionGoals: 'nutrition-goals', reviews: 'reviews', tasks: 'study-tasks', workouts: 'workouts', health: 'health', bodyProfile: 'body-profile', chatHistory: 'chat-history' };

export async function persistSnapshot(snapshot: Record<string, unknown>, desktopSave?: (patch: Record<string, unknown>) => Promise<unknown>, storage?: Pick<Storage, 'setItem'>) {
  if (desktopSave) return desktopSave(snapshot);
  const target = storage ?? globalThis.localStorage;
  if (!target) throw new Error('本地存储不可用');
  for (const [key, value] of Object.entries(snapshot)) {
    if (!keys[key]) throw new Error(`未知存储字段：${key}`);
    target.setItem(`qishi-${keys[key]}`, JSON.stringify(value));
  }
}
