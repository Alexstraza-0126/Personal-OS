import { sendAssistantTurn, type TurnPorts } from '../../modules/assistant';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { ChatLog, PlanProposalCards } from '../../modules/assistant/renderer';
import { MemorySettings } from '../../modules/preferences/renderer';
import { SuggestionCenter } from '../../modules/suggestions/renderer';
import { DailyReviewPanel, useFocusTimer } from '../../modules/focus-review/renderer';
import { createMemoryService, emptyMemorySnapshot, type MemoryDesktopApi } from '../../modules/preferences';
import { createProactiveExperience, createSuggestionCheckService, createSuggestionService, getDailyPlanningDay, emptySuggestionSnapshot, type ProactiveDesktopApi } from '../../modules/suggestions';

function versionedStore<T extends { generation: string | null; revision: number }>(initial: T) {
  let value = initial;
  return { read: () => value, transact: (expected: Pick<T, 'revision' | 'generation'>, change: (current: T) => T) => {
    if (value.revision !== expected.revision || value.generation !== expected.generation) throw Error('VERSION_CONFLICT');
    value = change(value);
    return value;
  } };
}

export function PreferencesPreview() {
  const [service] = useState(() => createMemoryService(versionedStore(emptyMemorySnapshot())));
  const [api] = useState<MemoryDesktopApi>(() => {
    const result = () => ({ ok: true as const, snapshot: service.getSnapshot() });
    return {
      getSnapshot: async () => result(),
      createMemory: async (...args) => { service.createMemory(...args); return result(); },
      deleteMemory: async (...args) => { service.deleteMemory(...args); return result(); },
      disableMemory: async (...args) => { service.disableMemory(...args); return result(); },
      updateMemory: async (...args) => { service.updateMemory(...args); return result(); },
      setMemoryEnabled: async (...args) => { service.setMemoryEnabled(...args); return result(); },
    };
  });
  return <><button onClick={() => { const s = service.getSnapshot(); service.setMemoryEnabled(!s.enabled, { expectedVersion: s, userConfirmed: true }); }}>模拟其他窗口修改</button><MemorySettings api={api} /></>;
}

export function SuggestionsPreview() {
  const [draft, setDraft] = useState('');
  const [clock] = useState(() => ({ time: Date.parse('2030-01-01T02:00:00Z') }));
  const [api] = useState<ProactiveDesktopApi>(() => {
    const now = () => new Date(clock.time).toISOString();
    const store = versionedStore(emptySuggestionSnapshot());
    const service = createSuggestionService(store, { now });
    const facts = () => {
      const metadata = { source: 'desktop', capturedAt: now(), calendarRevision: 1, complete: true, timeZone: 'Asia/Shanghai' } as const;
      const day = getDailyPlanningDay(now()).localDate;
      const task = { id: 'preview-lab', title: '合成实验报告', status: 'ready' as const, revision: 1, dueAt: '2030-01-02T02:00:00Z',
        source: 'manual', estimatedMinutes: 45, remainingMinutes: 45, calendarBlockIds: [], legacyScheduledEventId: null };
      return { tasks: { ...metadata, format: 'records' as const, tasks: [task], totalMatching: 1, truncated: false },
        calendar: { ...metadata, range: { startDate: day, endDate: day }, events: [] } };
    };
    const experience = createProactiveExperience(service, facts, () => false, now);
    const check = createSuggestionCheckService(service, scope => ({
      taskRisk: scope.taskRisk ? facts().tasks : null, dailyPlanning: scope.dailyPlanning ? facts() : null,
    }), now);
    return {
      getSnapshot: async () => ({ ok: true, snapshot: experience.getSnapshot() }),
      checkSuggestions: async options => ({ ok: true, ...await check.check(options) }),
      refresh: async options => ({ ok: true, snapshot: experience.refresh(options) }),
      updatePolicy: async (...args) => ({ ok: true, snapshot: experience.updatePolicy(...args) }),
      ignore: async (...args) => ({ ok: true, snapshot: experience.ignore(...args) }),
      snooze: async (...args) => ({ ok: true, snapshot: experience.snooze(...args) }),
      resumePlanning: async (...args) => ({ ok: true, ...experience.resumePlanning(...args) }),
      preparePlanning: async (...args) => ({ ok: true, ...experience.preparePlanning(...args) }),
    };
  });
  return <><button onClick={() => { clock.time += 86400000; }}>合成时钟前进一天</button>
    <SuggestionCenter api={api} onPrepare={result => setDraft(result.prompt)} /><output>{draft}</output></>;
}

export function FocusReviewPreview() {
  const [seconds, setSeconds] = useState(0);
  const [clock] = useState(() => ({ time: 0, start: null as number | null }));
  const [notice, setNotice] = useState('');
  const timer = useFocusTimer({
    notify: async () => ({ok:true}),
    recordActivity: async command => {
      if (command.type === 'start' || command.type === 'resume') clock.start = clock.time;
      else if (clock.start !== null) {
        const elapsed = Math.floor((clock.time - clock.start) / 1000);
        setSeconds(total => total + elapsed);
        clock.start = null;
      }
      return { id: 'preview-session', status: command.type === 'pause' ? 'paused' : command.type === 'finish' ? 'completed' : 'running' };
    },
  }, {id:'preview-block',taskId:'preview-task'}, setNotice, () => clock.time);
  const [reviews] = useState<Awaited<ReturnType<NonNullable<Window['qishiDesktop']>['listDailyReviews']>>>([]);
  const facts = (date: string) => ({ date, scheduledBlocks: 2, completedBlocks: 1, addedBlocks: 0, planSource: 'snapshot' as const,
    capturedAt: '2030-01-01T00:00:00Z', confirmedTasks: 0, focusSeconds: seconds, missingExecutionData: seconds ? 0 : 1 });
  return <><button onClick={() => void timer.togglePomodoro()}>{timer.pomodoroRunning ? '暂停合成专注' : '开始合成专注'}</button>
    <button onClick={() => { clock.time += 300000; }}>合成时钟前进五分钟</button>
    <output>{notice}</output><DailyReviewPanel today="2030-01-01" desktop={{
    listDailyReviews: async () => [...reviews], previewDailyReview: async date => facts(date),
    generateDailyReview: async (date, narrative) => {
      const row = { id: crypto.randomUUID(), date, version: reviews.filter(r => r.date === date).length + 1,
        narrative: narrative ?? '', facts: facts(date), createdAt: '2030-01-01T10:00:00Z' };
      reviews.unshift(row); return row;
    },
  }} /></>;
}

export function AssistantPreview() {
  const [messages, setMessages] = useState<TurnPorts['chatMessages']>([]);
  const [draft, setDraft] = useState('');
  const [scenario, setScenario] = useState('chat');
  const [actions, setActions] = useState<ComponentProps<typeof PlanProposalCards>['actions']>([]);
  const [busy, setBusy] = useState(false);
  const [cancelable, setCancelable] = useState(false);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const providerRequest = useRef<AbortController | null>(null);
  const planningDialogue = useRef<TurnPorts['planningDialogue']['current']>(null);
  const planningContextStart = useRef(0);
  useEffect(() => () => providerRequest.current?.abort(), []);
  const send = async () => {
    const quiet = () => {};
    const completed = {current: Promise.resolve()};
    await sendAssistantTurn({
      chatInput: draft, chatBusy: busy, proposalBusy: false, chatMessages: messages,
      setChatMessages: setMessages, setChatInput: setDraft, setChatBusy: setBusy,
      characterReaction: {startRequest: () => ({answer: quiet, failed: quiet, planPrepared: quiet, planFailed: quiet})},
      providerRequest, setCanCancelProvider: setCancelable, planningDialogue, aiReady: true, planningContextStart,
      appendChatMessage: (set, message) => set(list => [...list, message]), studyTasks: [], saveQueue: completed,
      calendarRevision: {current: 1}, readCaptureTasks: async () => [], getAiScheduleSnapshot: () => ({courses: [],events: []}),
      annotations: [], taskCourses: [], taskReferenceUnclear: {current:false}, capturedTaskId: {current:null},
      aiSchedulingTaskId:null, taskCapture:null, pendingTaskAction:null, batchActions:actions, setAiSchedulingTaskId:quiet,
      setPendingTaskAction:quiet, acknowledgeCapturedTask:quiet, setTaskCapture:quiet, setTaskCaptureError:quiet,
      setTaskActionError:quiet, rejectBatch:async () => {setActions([]);return true;},
      stageActions:async batch => {setActions(batch); setProposalId('synthetic');return 'synthetic';},
      performTaskAction:async () => {}, hydrated:true, saveError:'', saveGeneration:{current:1}, setPlanningCanContinue:quiet,
      proposalLock:{current:false}, draftQueue:completed, pendingProposalId:proposalId, setBatchActions:setActions,
      setPendingProposalId:setProposalId, setProposalTaskDraft:quiet, setProposalOverlaps:quiet, pendingProposalBasis:{current:undefined},
      setProposalError:quiet, aiNeedsKey:false, showNotice:quiet, readDetail:async () => 'standard', refreshAgenda:async () => {},
      getAgentContext:clock => async () => ({calendar:{source:'desktop',capturedAt:clock(),calendarRevision:1,complete:true,courses:[],events:[],annotations:[]},
        tasks:{source:'desktop',capturedAt:clock(),calendarRevision:1,complete:true,format:'records',tasks:[],calendarBlocks:[]}}),
      requestJson:async (prompt, _instructions, signal) => {
        await new Promise<void>((resolve,reject) => {
          const cancel = () => {clearTimeout(timer);reject(Error('已取消'));};
          const timer = setTimeout(() => {signal.removeEventListener('abort',cancel);resolve();},500);
          signal.addEventListener('abort',cancel,{once:true});
        });
        if(scenario === 'failure') throw Error('模拟服务暂不可用');
        const text = scenario === 'clarify' ? '希望哪天安排？' : '已收到合成消息。';
        if(Array.isArray(JSON.parse(prompt))) return JSON.stringify({intent:'chat',reply:text,actions:[]});
        if(scenario === 'plan') return JSON.stringify({kind:'schedule',title:'合成复习',day:1,mode:'exact',start:'14:00',end:'14:30',minutes:30});
        return JSON.stringify({kind:'reply',text});
      },
    });
  };
  return <><label>模拟响应<select value={scenario} onChange={e => setScenario(e.target.value)}>
    <option value="chat">对话</option><option value="clarify">澄清</option><option value="plan">排期草案</option><option value="failure">请求失败</option></select></label>
    <ChatLog count={messages.length} busy={busy} lastRole="assistant">{messages.map((text, i) => <p key={i}>{text.text}</p>)}</ChatLog>
    {actions.length > 0 && <PlanProposalCards actions={actions} courses={[]} busy={false} onChange={setActions} onCancel={() => setActions([])}
      onConfirm={async indices => { setMessages(list => [...list, {role:'assistant', text:`已确认 ${indices.length} 项合成安排。`}]); setActions(actions.filter((_, i) => !indices.includes(i))); }} />}
    <form onSubmit={e => { e.preventDefault(); send(); }}>
      <input aria-label="AI 消息" value={draft} onChange={e => setDraft(e.target.value)} /><button disabled={busy}>发送</button>
      {cancelable && <button type="button" onClick={() => providerRequest.current?.abort()}>取消请求</button>}
    </form></>;
}

