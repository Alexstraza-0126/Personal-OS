export class CourseMetadataError extends Error {}
const fail = message => { throw new CourseMetadataError(message); };
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail('课程修改只能包含名称和教师字段');
}
function text(value, required = false) {
  if (typeof value !== 'string' || value.length > 160 || value.split('').some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || (required && !value.trim())) fail('请填写有效课程名称或教师姓名（最多 160 字）');
  return value.trim();
}
function courseMap(courses) {
  if (!Array.isArray(courses) || courses.length > 500) fail('课程数据不完整，请重新打开应用');
  const map = new Map();
  for (const course of courses) {
    if (typeof course?.id !== 'string' || !course.id || map.has(course.id) || typeof course.name !== 'string' || typeof course.teacher !== 'string') fail('课程数据不完整，请重新打开应用');
    map.set(course.id, course);
  }
  return map;
}

export function buildCourseMetadataPreview(courses, rules) {
  object(rules, ['nameFind', 'nameReplace', 'teacherFind', 'teacherReplace']);
  const values = Object.fromEntries(Object.entries(rules).map(([key, value]) => [key, text(value)]));
  if (!values.nameFind && !values.teacherFind) fail('至少填写一项查找内容');
  courseMap(courses);
  const changes = [];
  for (const course of courses) {
    const name = values.nameFind ? course.name.split(values.nameFind).join(values.nameReplace).trim() : course.name;
    const teacher = values.teacherFind ? course.teacher.split(values.teacherFind).join(values.teacherReplace).trim() : course.teacher;
    text(name, true); text(teacher);
    if (name !== course.name || teacher !== course.teacher) changes.push({ id: course.id, before: { name: course.name, teacher: course.teacher }, after: { name, teacher } });
  }
  return changes;
}

export function applyCourseMetadataChanges(courses, changes) {
  const existing = courseMap(courses), updates = new Map();
  if (!Array.isArray(changes) || !changes.length || changes.length > 500) fail('请选择有效的课程修改预览');
  for (const change of changes) {
    object(change, ['id', 'before', 'after']); object(change.before, ['name', 'teacher']); object(change.after, ['name', 'teacher']);
    const current = existing.get(change.id);
    if (!current || updates.has(change.id)) fail('课程 ID 无效或重复，未保存修改');
    if (current.name !== change.before.name || current.teacher !== change.before.teacher) fail('课程数据已变化，请重新预览后确认');
    const name = text(change.after.name, true), teacher = text(change.after.teacher);
    if (name === current.name && teacher === current.teacher) fail('预览中没有实际修改');
    updates.set(change.id, { ...current, name, teacher });
  }
  return courses.map(course => updates.get(course.id) ?? course);
}

// Legacy courseKey can fall back to the name. Do not silently detach existing references.
export function assertStableCourseBindings(previous, next, state) {
  const keys = new Set([...(state.tasks ?? []).map(item => item.courseKey), ...(state.materialCollections ?? []).flatMap(item => [item.courseKey, item.id])].filter(value => typeof value === 'string'));
  previous.forEach((course, index) => {
    if (course.name !== next[index].name && !course.code?.trim() && keys.has(course.name.trim())) fail('该课程按名称关联了任务或资料；本次修改会改变关联，未保存。请先核对课程关联');
  });
}
