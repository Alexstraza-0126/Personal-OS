export type MaterialSort = 'name' | 'newest' | 'oldest' | 'size';
type FileEntry = { name: string; extension: string; size: number; addedAt: string };
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export function matchesMaterialName(name: string, query: string) {
  const normalized = name.normalize('NFKC').toLocaleLowerCase();
  return query.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => normalized.includes(word));
}
export function materialKind(file: FileEntry) {
  const extension = (file.extension || file.name.split('.').pop() || '').toLowerCase();
  if (['ppt', 'pptx', 'key', 'odp'].includes(extension)) return '演示文稿 / PPT';
  if (extension === 'pdf') return 'PDF';
  if (['doc', 'docx', 'txt', 'md', 'rtf', 'odt'].includes(extension)) return '文档与笔记';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(extension)) return '表格与数据';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic'].includes(extension)) return '图片';
  if (['mp4', 'mov', 'mkv', 'mp3', 'wav', 'm4a'].includes(extension)) return '音频与视频';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(extension)) return '压缩包';
  return '其他文件';
}
export function sortMaterials<T extends FileEntry>(files: T[], sort: MaterialSort, grouped: boolean): T[] {
  return [...files].sort((a, b) => {
    const group = grouped ? collator.compare(materialKind(a), materialKind(b)) : 0;
    if (group) return group;
    const delta = sort === 'size' ? b.size - a.size : sort === 'newest' ? (Date.parse(b.addedAt) || 0) - (Date.parse(a.addedAt) || 0) : sort === 'oldest' ? (Date.parse(a.addedAt) || 0) - (Date.parse(b.addedAt) || 0) : 0;
    return delta || collator.compare(a.name, b.name);
  });
}
export function compareMaterialNames(a: string, b: string) { return collator.compare(a, b); }

export function visibleMaterials<T extends { courseId: string; folder?: string; name: string }>(
  files: readonly T[], collection: { id: string; name: string }, folder: string, query: string,
) {
  const searching = Boolean(query.trim());
  const byCollection = searching && matchesMaterialName(collection.name, query);
  return files.filter(file => file.courseId === collection.id && (searching
    ? byCollection || matchesMaterialName(file.name, query)
    : (file.folder || '') === folder));
}
