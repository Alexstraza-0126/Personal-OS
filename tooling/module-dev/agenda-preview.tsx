import { useState } from 'react';
import { CalendarWeek, TaskBoard } from '../../application/composition/renderer';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import {
  dayNames, parseQuickEvent, prepareEvent, queryAvailability, queryCalendar, type CalendarEvent, type CalendarSnapshot, type EventDraft,
} from '../../modules/calendar';
import { EventEditor } from '../../modules/calendar/renderer';
import { changeTaskCompletion, saveTask, type TaskSnapshot } from '../../modules/tasks';
import type { TaskBoardFilter } from '../../modules/tasks/renderer';

export const previewDay = '2026-11-30';
export const calendarFixture: CalendarSnapshot = {
  revision: 1,
  courses: [{
    id: 'fixture-course', name: '合成课程', day: 1, row: 1, span: 1, location: '模拟教室', teacher: '',
    weeks: '第 1 周', code: '', tone: 'blue', time: '08:30–10:05', activeWeeks: [1], semesterStart: previewDay,
  }],
  events: [{
    id: 'fixture-event', title: '合成日程', date: previewDay, startTime: '10:30', endTime: '11:30',
    day: 1, week: 14, row: 2, note: '', taskId: 'fixture-task',
  }],
  annotations: [],
};
export const taskFixture: TaskSnapshot = {
  revision: 1,
  tasks: [{
    id: 'fixture-task', title: '合成作业', status: 'ready', source: '课程作业', note: '',
    dueAt: `${previewDay}T20:00:00+08:00`, createdAt: `${previewDay}T07:00:00+08:00`,
  }],
};

function fakePort<T extends { revision: number }>(initial: T) {
  let snapshot = structuredClone(initial);
  let fail = false;
  return {
    read: async () => snapshot,
    write: async (next: T) => {
      if (fail) { fail = false; throw new Error('模拟保存失败，修改仍可重试'); }
      if (next.revision !== snapshot.revision) throw new Error('版本冲突，已刷新，请核对后重试');
      snapshot = { ...next, revision: snapshot.revision + 1 };
      return snapshot;
    },
    advance: () => { snapshot = { ...snapshot, revision: snapshot.revision + 1 }; },
    fail: () => { fail = true; },
  };
}

const clock = () => new Date(`${previewDay}T07:00:00+08:00`);
const range = { startDate: previewDay, endDate: previewDay };

export function CalendarPreview() {
  const [snapshot, setSnapshot] = useState(calendarFixture);
  const [port] = useState(() => fakePort(calendarFixture));
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const [quickText, setQuickText] = useState('');
  const [message, feedback] = useState('');
  const [showFree, setShowFree] = useState(false);
  const view = queryCalendar(snapshot, range);
  const free = queryAvailability(snapshot, range, { startTime: '08:00', endTime: '18:00' }, clock(), 30);
  const open = (event: CalendarEvent) => {
    setEditing(event);
    setDraft({ title: event.title, note: event.note, date: event.date ?? previewDay, endDate: event.endDate,
      startTime: event.startTime ?? '09:00', endTime: event.endTime ?? '10:00' });
  };
  async function save(events: CalendarEvent[]) {
    try {
      setSnapshot(await port.write({ ...snapshot, events }));
      setDraft(null);
      feedback('已保存');
    } catch (error) {
      setSnapshot(await port.read());
      feedback(String(error instanceof Error ? error.message : error));
    }
  }
  return <main className="agenda-preview">
    <h1>Calendar 独立预览</h1>
    <div className="preview-controls">
      <button onClick={() => { setEditing(null); setDraft({ title: '', note: '', date: previewDay, startTime: '12:00', endTime: '13:00' }); }}>新建日程</button>
      <button onClick={() => setShowFree(value => !value)}>查看空闲时间</button>
      <button onClick={port.fail}>模拟保存失败</button>
      <button onClick={port.advance}>模拟版本冲突</button>
    </div>
    <output>{message}</output>
    <CalendarWeek weekNumber={14} livePosition={{ week: 14, day: 1 }}
      weekDates={dayNames.map((label, index) => ({ label, date: String(index ? index : 30), month: index ? 12 : 11, active: index === 0 }))}
      visibleCourses={snapshot.courses} visibleCustom={view.events} annotations={snapshot.annotations}
      openCourse={course => feedback(`${course.name} · ${course.time}`)} openCustom={open}
      onDay={() => feedback('请选择一项课程或日程')}
      onCreate={(_day, startTime, endTime) => { setEditing(null); setDraft({ title: '', note: '', date: previewDay, startTime, endTime }); }} />
    {showFree && <ul aria-label="空闲时间">{free.freeSlots.map(slot => <li key={slot.startAt}>{slot.startTime}–{slot.endTime}</li>)}</ul>}
    <Dialog open={draft !== null} onOpenChange={open => { if (!open) setDraft(null); }}>
      {draft && <DialogContent className="qishi-dialog">
        <EventEditor eventForm={draft} setEventForm={setDraft} editing={!!editing} quickText={quickText} setQuickText={setQuickText}
          quickHint={message} applyQuickParse={() => {
            const parsed = parseQuickEvent(quickText, previewDay);
            if (!parsed || parsed.error) { feedback(parsed?.error ?? '没有识别到日期、时间或事项'); return; }
            setDraft({ ...draft, title: parsed.title ?? draft.title, date: parsed.date ?? draft.date,
              startTime: parsed.startTime ?? draft.startTime, endTime: parsed.endTime ?? draft.endTime });
          }}
          onCancel={() => setDraft(null)} onSubmit={event => {
            event.preventDefault();
            try { void save(prepareEvent(snapshot, draft, { id: editing?.id ?? crypto.randomUUID(), now: clock() }).events); }
            catch (error) { feedback(error instanceof Error ? error.message : String(error)); }
          }} />
        {editing && <div className="preview-controls">
          <button onClick={() => void save(snapshot.events.filter(event => event.id !== editing.id))}>删除日程</button>
          <button onClick={() => void save(snapshot.events.map(event => event.id === editing.id ? { ...event, completed: !event.completed } : event))}>切换完成状态</button>
        </div>}
      </DialogContent>}
    </Dialog>
  </main>;
}

export function TasksPreview() {
  const [snapshot, setSnapshot] = useState(taskFixture);
  const [filter, setFilter] = useState<TaskBoardFilter>('unfinished');
  const [message, feedback] = useState('');
  const [port] = useState(() => fakePort(taskFixture));
  const save = async (tasks: TaskSnapshot['tasks']) => {
    try { setSnapshot(await port.write({ ...snapshot, tasks })); }
    catch (error) { setSnapshot(await port.read()); throw error; }
  };
  return <main className="agenda-preview">
    <h1>Tasks 独立预览</h1>
    <div className="preview-controls">
      <button onClick={port.fail}>模拟保存失败</button>
      <button onClick={port.advance}>模拟版本冲突</button>
    </div>
    <output>{message}</output>
    <TaskBoard tasks={[...snapshot.tasks]} courses={[{ key: 'fixture-course', name: '合成课程' }]} events={[...calendarFixture.events]}
      onSave={task => save(saveTask(snapshot.tasks, task))}
      onComplete={async id => {
        const change = changeTaskCompletion(snapshot.tasks, id, clock());
        if (change) await save(change.tasks);
      }}
      onDelete={task => save(snapshot.tasks.filter(item => item.id !== task.id))}
      onSchedule={task => feedback(`已请求 Calendar 安排：${task.title}`)}
      onViewEvent={id => feedback(`已请求打开 Calendar 日程：${id}`)}
      onLibrary={() => feedback('已请求打开合成资料库')} onDirty={() => {}}
      filter={filter} onFilterChange={setFilter} />
  </main>;
}
