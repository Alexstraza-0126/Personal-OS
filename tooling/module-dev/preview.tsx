import { homeworkDeadlines } from '../../modules/tasks';
import type { ComponentProps } from 'react';
import type { HomeworkDeadlinesCard } from '../../modules/tasks/renderer';
import { standaloneEntries } from '../../application/composition/renderer';
import { lazy, StrictMode, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { bindModuleSlot } from '../../application/renderer-shell/module-slot';
import { validateRegistry } from '../../application/renderer-shell/registry';
import { rendererModules } from '../../application/module-registry';
import { createLocalToolsPort, makeToolRequest, usePickerSession, useToolsModel, type ImportantDatesSnapshot } from '../../modules/personal-tools';
import { MilestoneManager, PickerManager } from '../../application/composition/renderer';
import { Dialog } from '../../components/ui/dialog';
import './preview.css';
import '../../lib/theme/themes.css';

const fixture: ImportantDatesSnapshot = {
  tasks: [{ id: 'task-1', title: '物理报告截止', status: 'ready', dueAt: '2026-11-29', priority: 'high' }],
  events: [{ id: 'event-1', title: '模拟考试', date: '2026-12-01', startTime: '10:00' }],
  milestones: [{ id: 'date-1', title: '项目纪念日', date: '2025-11-28', annual: true }],
};
const empty: ImportantDatesSnapshot = { tasks: [], events: [], milestones: [] };
let snapshot = fixture;
const listeners = new Set<() => void>();
const source = {
  getSnapshot: () => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
const clock = { now: () => new Date('2026-11-28T10:00:00+08:00') };
const registration = rendererModules.personalTools;
const entry = registration.dashboardCards[0];
const missing = { ...registration, requires: ['test-required'] };
const availability = (candidate: typeof registration | typeof missing) =>
  validateRegistry([candidate]).get(candidate.id) ?? { available: false as const, reason: '未注册' };
const Card = bindModuleSlot(entry, availability(registration));
const MissingCard = bindModuleSlot(entry, availability(missing));
const BrokenCard = bindModuleSlot({ ...entry, load: async () => { throw new Error('Synthetic loader failure'); } }, availability(registration));
const CharacterPreview = lazy(async () => ({ default: (await import('./character-preview')).CharacterPreview }));
const CalendarPreview = lazy(async () => ({ default: (await import('./agenda-preview')).CalendarPreview }));
const TasksPreview = lazy(async () => ({ default: (await import('./agenda-preview')).TasksPreview }));
const FitnessPreview = lazy(async () => ({ default: (await import('./wellness-preview')).FitnessPreview }));
const NutritionPreview = lazy(async () => ({ default: (await import('./wellness-preview')).NutritionPreview }));
const KnowledgePreview = lazy(async () => ({ default: (await import('./knowledge-preview')).KnowledgePreview }));

function previewPort() {
  let rejectNext = false;
  const port = createLocalToolsPort({
    milestones: fixture.milestones.map(item => ({ ...item, note: '' })),
    picker: [{ id: 'sample-picker', title: '午饭抽取', options: ['面馆', '食堂'] }],
  }, async () => {
    if (!rejectNext) return;
    rejectNext = false;
    throw new Error('Synthetic storage failure');
  });
  return { port, failNext: () => { rejectNext = true; } };
}

function PersonalToolsPreview() {
  const [mode, setMode] = useState('ready');
  const [feedback, setFeedback] = useState('');
  const [manage, setManage] = useState<'milestones' | 'picker' | null>(null);
  const [{ port: fakePort, failNext }] = useState(previewPort);
  const tools = useToolsModel(fakePort);
  const picker = usePickerSession(tools);
  const Entry = mode === 'missing' ? MissingCard : mode === 'broken' ? BrokenCard : Card;

  function replaceSnapshot(value: ImportantDatesSnapshot) {
    snapshot = value;
    for (const listener of listeners) listener();
  }

  async function simulateOtherWindow() {
    const current = await fakePort.read();
    const item = current.values.milestones[0];
    if (!item) return;
    const response = await fakePort.execute(makeToolRequest({
      type: 'saveMilestone', id: item.id, draft: { ...item, note: '模拟另一窗口已保存' },
    }, current));
    setFeedback(response.ok ? '已模拟另一窗口保存' : response.error.message);
  }

  return (
    <main style={{ maxWidth: 900, margin: '24px auto', padding: 16 }}>
      <h1>重要日模块预览</h1>
      <div className="preview-controls">
      <label>卡片状态 <select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="ready">已注册</option>
        <option value="missing">缺少依赖</option>
        <option value="broken">加载失败</option>
        <option value="off">卸载</option>
      </select></label>
      <button type="button" onClick={() => replaceSnapshot(fixture)}>合成数据</button>
      <button type="button" onClick={() => replaceSnapshot(empty)}>空数据</button>
      <button type="button" onClick={() => setFeedback(`订阅数：${listeners.size}`)}>查看订阅数</button>
      <button type="button" disabled={!tools.ready} onClick={() => setManage('milestones')}>编辑合成重要日</button>
      <button type="button" disabled={!tools.ready} onClick={() => setManage('picker')}>编辑合成抽取项目</button>
      <output aria-label="预览操作结果">{feedback}</output>
      </div>
      {mode !== 'off' && <Entry source={source} clock={clock}
        onOpen={item => setFeedback(item.title)} onManage={() => setFeedback('管理入口')} />}
      <Dialog open={manage !== null} onOpenChange={open => { if (!open) setManage(null); }}>
        {manage === 'milestones' && <MilestoneManager model={tools} today="2026-11-28"
          onClose={() => setManage(null)} onNotice={setFeedback}
          intro={<div className="preview-controls">
            <button type="button" onClick={failNext}>模拟保存失败</button>
            <button type="button" onClick={() => void simulateOtherWindow()}>模拟另一窗口保存</button>
          </div>} />}
        {manage === 'picker' && <PickerManager model={tools} session={picker} onNotice={setFeedback} />}
      </Dialog>
    </main>
  );
}

const tasksOnly = validateRegistry([rendererModules.tasks]).get('tasks')!;
const HomeworkSlot = bindModuleSlot<ComponentProps<typeof HomeworkDeadlinesCard>>({
  id: 'preview.homework', title: '作业与截止提醒',
  load: async () => ({ default: (await import('../../modules/tasks/renderer')).HomeworkDeadlinesCard }),
}, tasksOnly);

function DashboardPreview() {
  const [notice, setNotice] = useState('');
  const [emptyMode, setEmptyMode] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [failed, setFailed] = useState(false);
  const [optional, setOptional] = useState(true);
  const dashboardSource = { getSnapshot: () => emptyMode ? empty : fixture, subscribe: () => () => {} };
  const Dates = failed ? BrokenCard : Card;
  const missingCalendar = !optional && tasksOnly.available && tasksOnly.missingOptional.includes('calendar');
  const summary = homeworkDeadlines(emptyMode ? [] : [{
    id: 'preview-homework', title: '合成作业', note: '', source: '课程作业', courseKey: 'demo',
    status: 'inbox', dueAt: '2026-11-29T10:00:00+08:00', createdAt: '2026-11-28T08:00:00+08:00',
  }], clock.now(), missingCalendar ? [] : [{ key: 'demo', name: '合成课程' }]);
  return <main><h1>Dashboard</h1>
    <div className="preview-controls">
      <button onClick={() => setEmptyMode(value => !value)}>{emptyMode ? '显示样例' : '显示空状态'}</button>
      <button onClick={() => setOptional(value => !value)}>{optional ? '移除可选课程目录' : '恢复课程目录'}</button>
      <button disabled={!mounted} onClick={() => setFailed(value => !value)}>{failed ? '恢复重要日' : '模拟重要日加载失败'}</button>
      <button onClick={() => { setMounted(value => !value); setFailed(false); }}>{mounted ? '卸载重要日' : '重新挂载重要日'}</button>
    </div>
    {missingCalendar && <p>可选课程目录不可用，作业仍按截止时间展示。</p>}
    {mounted && <Dates source={dashboardSource} clock={clock} onOpen={item => setNotice(item.title)} onManage={() => setNotice('管理重要日')} />}
    <HomeworkSlot summary={summary} onOpen={item => setNotice(item.title)}
      onManage={() => setNotice('查看合成任务')} onSchedule={item => setNotice(`预览安排 · ${item.title}`)}
      onComplete={async () => { throw new Error('合成预览不会保存任务'); }} />
    {standaloneEntries.flatMap(entry => entry.cards.map(card => <card.Slot key={card.id} />))}
    <output>{notice}</output>
  </main>;
}

function Preview() {
  const [selected, setSelected] = useState<keyof typeof previews>(() => {
    const id = new URLSearchParams(location.search).get('module');
    return id && Object.hasOwn(previews, id) ? id as keyof typeof previews : 'personal-tools';
  });
  const Selected = previews[selected];
  return <>
    <div className="preview-controls preview-module-choice">
      <label>预览模块 <select value={selected} onChange={event => {
        const id = event.target.value as keyof typeof previews;
        const url = new URL(location.href); url.searchParams.set('module', id);
        history.replaceState(null, '', url); setSelected(id);
      }}>
        <option value="personal-tools">PersonalTools</option>
        <option value="character">Character</option>
        <option value="calendar">Calendar</option>
        <option value="tasks">Tasks</option>
        <option value="fitness">Fitness</option><option value="nutrition">Nutrition</option>
        <option value="assistant">Assistant</option>
        <option value="preferences">Preferences</option>
        <option value="suggestions">Suggestions</option>
        <option value="focus-review">FocusReview</option>
        <option value="dashboard">Dashboard</option>
        <option value="knowledge">Knowledge</option>
        {standaloneEntries.filter(entry => entry.pages.length).map(entry => <option key={entry.id} value={entry.id}>{entry.pages[0].title}</option>)}
      </select></label>
    </div>
    <Suspense fallback={<output>正在加载模块</output>}><Selected /></Suspense>
  </>;
}

const AssistantPreview = lazy(async () => ({ default: (await import('./assistant-preview')).AssistantPreview }));
const PreferencesPreview = lazy(async () => ({ default: (await import('./assistant-preview')).PreferencesPreview }));
const SuggestionsPreview = lazy(async () => ({ default: (await import('./assistant-preview')).SuggestionsPreview }));
const FocusReviewPreview = lazy(async () => ({ default: (await import('./assistant-preview')).FocusReviewPreview }));
const previews: Record<string, React.ComponentType> = { dashboard: DashboardPreview, ...Object.fromEntries(standaloneEntries.filter(entry => entry.pages.length).map(entry => [entry.id, entry.pages[0].Slot])), 'focus-review': FocusReviewPreview, 'suggestions': SuggestionsPreview, 'preferences': PreferencesPreview, 'assistant': AssistantPreview, 'personal-tools': PersonalToolsPreview, character: CharacterPreview, calendar: CalendarPreview, tasks: TasksPreview, knowledge: KnowledgePreview, fitness: FitnessPreview, nutrition: NutritionPreview };

const root = document.getElementById('root');
if (!root) throw new Error('找不到预览挂载节点');
createRoot(root).render(<StrictMode><Preview /></StrictMode>);
