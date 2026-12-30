type Collections = {
  courses: unknown[];
  events: unknown[];
  tasks: unknown[];
  workouts: unknown[];
  meals: unknown[];
  milestones: unknown[];
  reviews: unknown[];
  picker: unknown[];
  materialCollections: { id: string }[];
};

const labels = {
  courses: '固定课程', events: '个人日程', tasks: '待办', workouts: '训练',
  meals: '饮食', milestones: '重要日', reviews: '课后小结', picker: '抽取名单',
  materialCollections: '资料分类',
};

export function backupImpact(before: Collections, data: Collections, fields: Set<string>) {
  const incoming = new Set(data.materialCollections.map(item => item.id));
  return (Object.keys(labels) as (keyof Collections)[]).map(key => {
    const current = before[key].length;
    const retained = key === 'materialCollections'
      ? before.materialCollections.filter(item => !incoming.has(item.id)).length : 0;
    const after = key === 'courses' ? current : data[key].length + retained;
    const action = key === 'courses' ? '保留' : key === 'materialCollections' ? '合并，同 ID 替换' : '替换';
    return {
      name: labels[key], current, after, clearing: current > 0 && after === 0,
      action: fields.has(key) ? action : key === 'materialCollections' ? '缺失，全部保留' : '缺失，按空列表替换',
    };
  });
}
