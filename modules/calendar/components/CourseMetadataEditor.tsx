import { useId, useState } from 'react';
import { Layers3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { CourseMetadataPreview, CourseMetadataRules } from '../course-metadata.mjs';

export function CourseMetadataEditor({ courses, initialName, busy, onPreview, onConfirm, onCancel }: {
  courses: readonly { id: string; day: number; time: string }[]; initialName: string; busy: boolean;
  onPreview: (rules: CourseMetadataRules) => Promise<CourseMetadataPreview>;
  onConfirm: (preview: CourseMetadataPreview) => Promise<void>; onCancel: () => void;
}) {
  const id = useId();
  const [rules, setRules] = useState<CourseMetadataRules>({ nameFind: initialName, nameReplace: initialName, teacherFind: '', teacherReplace: '' });
  const [preview, setPreview] = useState<CourseMetadataPreview | null>(null);
  const [reading, setReading] = useState(false), [error, setError] = useState('');
  const disabled = busy || reading;
  const coursePosition = (courseId: string) => {
    const course = courses.find(item => item.id === courseId);
    return course ? `星期${['一', '二', '三', '四', '五', '六', '日'][course.day - 1]} · ${course.time}` : '';
  };
  const edit = (key: keyof CourseMetadataRules, value: string) => { setRules(current => ({ ...current, [key]: value })); setPreview(null); setError(''); };
  const generatePreview = async () => {
    if (disabled) return;
    setReading(true); setError(''); setPreview(null);
    try { setPreview(await onPreview(rules)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '预览失败，请重试'); }
    finally { setReading(false); }
  };
  const confirm = async () => {
    if (disabled || !preview?.changes.length) return;
    setError('');
    try { await onConfirm(preview); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败，修改未确认成功'); }
  };
  return <DialogContent className="qishi-dialog batch-course-dialog course-metadata-dialog">
    <DialogHeader><div className="detail-icon batch"><Layers3 /></div><DialogTitle>批量修改课程</DialogTitle>
      <DialogDescription>按文字查找并替换课程名称或教师姓名。先核对预览，再确认保存；上课日期、节次、时间和课程关联保持原样。</DialogDescription></DialogHeader>
    <form onSubmit={event => { event.preventDefault(); void generatePreview(); }}>
      <div className="batch-edit-grid">
        <section><header><span>课程名称</span><small>替换所有匹配文字，不使用正则表达式</small></header>
          <label htmlFor={`${id}-name-find`}>查找<Input id={`${id}-name-find`} aria-label="课程名称查找" value={rules.nameFind} maxLength={160} disabled={disabled} onChange={event => edit('nameFind', event.target.value)} /></label>
          <label htmlFor={`${id}-name-replace`}>替换为<Input id={`${id}-name-replace`} aria-label="课程名称替换为" value={rules.nameReplace} maxLength={160} disabled={disabled} onChange={event => edit('nameReplace', event.target.value)} /></label></section>
        <section><header><span>授课教师</span><small>只更改姓名，不影响排课</small></header>
          <label htmlFor={`${id}-teacher-find`}>查找<Input id={`${id}-teacher-find`} aria-label="教师名称查找" value={rules.teacherFind} maxLength={160} disabled={disabled} onChange={event => edit('teacherFind', event.target.value)} /></label>
          <label htmlFor={`${id}-teacher-replace`}>替换为<Input id={`${id}-teacher-replace`} aria-label="教师名称替换为" value={rules.teacherReplace} maxLength={160} disabled={disabled} onChange={event => edit('teacherReplace', event.target.value)} /></label></section>
      </div>
      <Button type="submit" variant="outline" disabled={disabled || (!rules.nameFind.trim() && !rules.teacherFind.trim())}>{reading ? '正在读取课程…' : '预览修改'}</Button>
    </form>
    {error && <p role="alert" className="course-metadata-error">{error}</p>}
    {preview && <section aria-label="课程修改预览" className="course-metadata-preview">
      <strong>{preview.changes.length ? `将修改 ${preview.changes.length} 条课程记录` : '没有找到需要修改的课程'}</strong>
      {preview.changes.map(change => <article key={change.id}>
        <strong>{change.before.name}</strong>
        <small className="course-metadata-position">{coursePosition(change.id)}</small>
        {change.before.name !== change.after.name && <p><span>课程名称</span><del>{change.before.name}</del><span aria-hidden="true">→</span><b>{change.after.name}</b></p>}
        {change.before.teacher !== change.after.teacher && <p><span>授课教师</span><del>{change.before.teacher || '未填写'}</del><span aria-hidden="true">→</span><b>{change.after.teacher || '清空姓名'}</b></p>}
      </article>)}
      <small>修改查找或替换内容后，需要重新生成预览。</small>
    </section>}
    <DialogFooter><Button type="button" variant="outline" disabled={disabled} onClick={onCancel}>取消</Button>
      <Button type="button" disabled={disabled || !preview?.changes.length} onClick={() => void confirm()}>{busy ? '正在保存…' : `确认保存 ${preview?.changes.length ?? 0} 条`}</Button></DialogFooter>
  </DialogContent>;
}
