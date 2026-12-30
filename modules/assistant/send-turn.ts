import { shanghaiClock, scheduleContext } from '@/lib/ai-schedule';
import { type ChatMessage, timestampChatMessage, chatMessageContext } from './chat-message';
import { routeConversationIntent } from './planning/intent-router';
import { localConversationReply } from './conversation-policy';
import { conversationTurnInstructions, modelPlanningContext, parseConversationResult } from './ai-conversation';
import { slotTimes } from '@/modules/calendar';
import { interpretationInstructions, interpretTurn, planInterpreted } from './planning/service/interpreted-turn';
import { effectiveCourses } from '@/modules/calendar/domain.mjs';
import { queryHomeworkTasks, taskDuplicates, resolveTaskReference, queryTasks, readTaskCaptureInput, deadlineLabel } from './planning/service/task-capture';
import { normalizeTaskDraft } from '../tasks/domain.mjs';
import { assertCurrentPlanningResponse } from './planning-response-guard';
import { taskOperations, refersToCurrentTask } from './planning/task-intent';
import { type PlanningServiceResult, type PlanningServiceOptions } from './planning/service/types';
import { invalidatePlanningDraft } from './planning/service/planning-dialogue';
import { runPlanningAgent } from './planning';
import { ConversationResponseError } from '../../shared/ai-provider/conversation-response';
import type { KnowledgeAgentOptions } from './agent/knowledge-agent';
import { runKnowledgeAgent } from './agent/knowledge-agent';
import { needsInterpretation } from './routing';
import type { AgentContextReader, AgentProposalBasis } from './planning/service/types';
import type { StudyTask, TaskDraft } from '../tasks';
import type { Course } from '../calendar';
import type { PendingTaskAction } from '../tasks';
import type { PlanningDialogue } from './planning/service/planning-dialogue';
import type { TaskCapture } from './planning/service/task-capture';
import type { PlanAction, HolidayAnnotation, ProposalOverlapPreview } from '../../lib/personal-os-model';
// Old chat records contain only the rendered text. Keep generated focus prompts
// and draft explanations on the device, including after a restart.
const localFocusText = /回复“采用专注时长”可选用已保存的|已按你本次选择的专注时长安排/;

type Setter<T> = React.Dispatch<React.SetStateAction<T>>;
type Ref<T> = React.RefObject<T>;
type ChatMessageSetter = Setter<ChatMessage[]>;
type ScheduleSnapshot = { courses: (Course & {fallbackEnd: string})[]; events: {id:string;title:string;date:string;startTime:string;endTime:string;endDate?:string;completed?:boolean;fixed?:boolean}[] };

export type TurnPorts = {
  calendarPage?: Ref<import('./planning/service/types').CalendarPage | undefined>;
  knowledgeTurn?: Omit<KnowledgeAgentOptions, 'question' | 'history' | 'signal'> & {
    session: string;
    isCurrent: () => boolean;
    readChatMessages?: () => ChatMessage[];
    edit?: { turnId: string; text: string; inline?: boolean };
  };
  chatInput: string;
  chatBusy: boolean;
  proposalBusy: boolean;
  chatMessages: ChatMessage[];
  setChatMessages: Setter<ChatMessage[]>;
  setChatInput: Setter<string>;
  setChatBusy: Setter<boolean>;
  characterReaction: { startRequest(text: string): { answer(): void; failed(): void; planPrepared(): void; planFailed(): void } };
  providerRequest: Ref<AbortController | null>;
  setCanCancelProvider: Setter<boolean>;
  planningDialogue: Ref<PlanningDialogue | null>;
  aiReady: boolean;
  planningContextStart: Ref<number>;
  appendChatMessage: (setMessages: ChatMessageSetter, message: ChatMessage) => void;
  studyTasks: StudyTask[];
  saveQueue: Ref<Promise<unknown>>;
  calendarRevision: Ref<number>;
  readCaptureTasks: () => Promise<StudyTask[]>;
  getAiScheduleSnapshot: () => ScheduleSnapshot;
  annotations: HolidayAnnotation[];
  taskCourses: { key: string; name: string; }[];
  taskReferenceUnclear: Ref<boolean>;
  capturedTaskId: Ref<string | null>;
  aiSchedulingTaskId: string | null;
  taskCapture: TaskCapture | null;
  pendingTaskAction: PendingTaskAction | null;
  batchActions: PlanAction[];
  setAiSchedulingTaskId: Setter<string | null>;
  setPendingTaskAction: Setter<PendingTaskAction | null>;
  acknowledgeCapturedTask: (task: StudyTask, saved?: boolean) => void;
  setTaskCapture: Setter<TaskCapture | null>;
  setTaskCaptureError: Setter<string>;
  setTaskActionError: Setter<string>;
  rejectBatch: () => Promise<boolean>;
  stageActions: (actions: PlanAction[], revision?: number, taskId?: string | null, basis?: AgentProposalBasis, task?: TaskDraft, retired?: boolean) => Promise<string | undefined>;
  performTaskAction: (kind: "deadline" | "complete", input: string, target: StudyTask) => Promise<void>;
  hydrated: boolean;
  saveError: string;
  saveGeneration: Ref<number>;
  setPlanningCanContinue: Setter<boolean>;
  proposalLock: Ref<boolean>;
  draftQueue: Ref<Promise<unknown>>;
  pendingProposalId: string | null;
  setBatchActions: Setter<PlanAction[]>;
  setPendingProposalId: Setter<string | null>;
  setProposalTaskDraft: Setter<TaskDraft | null>;
  setProposalOverlaps: Setter<ProposalOverlapPreview | null>;
  pendingProposalBasis: Ref<AgentProposalBasis | undefined>;
  setProposalError: Setter<string>;
  aiNeedsKey: boolean;
  showNotice: (message: string) => void;
  getAgentContext: (now: () => string) => AgentContextReader | null;
  requestJson: (prompt: string, system: string, signal: AbortSignal) => Promise<string>;
  readFocusPreference?: PlanningServiceOptions['readFocusPreference'];
  readDetail: () => Promise<'concise' | 'standard' | 'detailed'>;
  refreshAgenda: (revision: number | null, generation: number) => Promise<void>;
  desktop?: Pick<NonNullable<Window['qishiDesktop']>, 'getPlanningMemoryContext' | 'rejectPlanProposal'>;
};

function knowledgeHistory(messages: ChatMessage[], session: string) {
  const history: KnowledgeAgentOptions['history'][number][] = [];
  // Check adjacency before filtering sessions so unrelated turns cannot form a pair.
  for (let i = 0; i < messages.length; i++) {
    const question = messages[i], answer = messages[i + 1];
    if (question.role !== 'user' || question.knowledgeSession !== session) continue;
    if (question.knowledgeStopped) {
      history.push({ role: 'user', text: question.text, knowledgeStopped: true });
      continue;
    }
    if (answer?.role !== 'assistant' || answer.knowledgeSession !== session
      || question.knowledgeTurnId !== answer.knowledgeTurnId) continue;
    history.push(
      { role: 'user', text: question.text },
      { role: 'assistant', text: answer.text, knowledgeRevision: answer.knowledgeRevision,
        citations: answer.citations },
    );
  }
  return history;
}

export async function sendAssistantTurn({
  calendarPage, knowledgeTurn, chatInput, chatBusy, proposalBusy, chatMessages, setChatMessages,
  setChatInput, setChatBusy, characterReaction, providerRequest, setCanCancelProvider,
  planningDialogue, aiReady, planningContextStart, appendChatMessage, studyTasks,
  saveQueue, calendarRevision, readCaptureTasks, getAiScheduleSnapshot, annotations,
  taskCourses, taskReferenceUnclear, capturedTaskId, aiSchedulingTaskId, taskCapture,
  pendingTaskAction, batchActions, setAiSchedulingTaskId, setPendingTaskAction, acknowledgeCapturedTask,
  setTaskCapture, setTaskCaptureError, setTaskActionError, rejectBatch, stageActions,
  performTaskAction, hydrated, saveError, saveGeneration, 
  setPlanningCanContinue,
  proposalLock, draftQueue, pendingProposalId, setBatchActions, setPendingProposalId,
  setProposalTaskDraft, setProposalOverlaps, pendingProposalBasis, setProposalError, aiNeedsKey,
  showNotice,
  getAgentContext, requestJson, desktop, readFocusPreference, readDetail, refreshAgenda,
}: TurnPorts, preset?: string) {

    const edit = knowledgeTurn?.edit;
    const text = (edit?.text ?? preset ?? chatInput).trim();
    if (!text || chatBusy || proposalBusy) return;
    const page = !knowledgeTurn && text === '继续查看' ? calendarPage?.current : undefined;
    if (calendarPage) calendarPage.current = undefined;
    const isTarget = (message: ChatMessage) => !!edit && message.knowledgeSession === knowledgeTurn?.session
      && message.knowledgeTurnId === edit.turnId;
    const hasTarget = (history: ChatMessage[]) => history.some(message => message.role === 'user' && isTarget(message));
    if (knowledgeTurn && edit && (!edit.turnId || !hasTarget(chatMessages)
        || !knowledgeTurn.isCurrent() || text.length > 6000)) {
      showNotice('无法重新发送，请检查原提问和当前资料会话。');
      return;
    }
    // Only the model sees the edit until the replacement succeeds. Chat changes are autosaved.
    const previous = edit ? chatMessages.filter(message => !isTarget(message)) : chatMessages;
    const requestedAt = new Date();
    const requestDate = shanghaiClock(requestedAt).date;
    const question = timestampChatMessage({
      role: 'user', text, ...(knowledgeTurn && { knowledgeSession: knowledgeTurn.session, knowledgeTurnId: crypto.randomUUID() }),
    }, requestedAt);
    const messages = [...previous, question];
    if (!edit) {
      setChatMessages(messages);
      setChatInput('');
    }
    // Preserve absolute history indices for the planner even when scoped turns are interleaved.
    const nextMessages = messages.slice(planningContextStart.current).filter(message =>
      !message.knowledgeSession && !message.butler && !(message.role === 'assistant' && localFocusText.test(message.text)));
    setChatBusy(true);
    const feedback = characterReaction.startRequest(text);
    let characterPlanning = false;

    const ask = async (prompt: string, system: string) => {
      const controller = new AbortController();
      providerRequest.current = controller;
      setCanCancelProvider(true);
      try { return await requestJson(prompt, system, controller.signal); }
      catch (error) { if (controller.signal.aborted) throw Error('请求已取消'); throw error; }
      finally { providerRequest.current = null; setCanCancelProvider(false); }
    };

    try {

      if (knowledgeTurn) {
        const { session, isCurrent, knowledge, model, onProgress } = knowledgeTurn;
        const controller = new AbortController();
        providerRequest.current = controller;
        setCanCancelProvider(true);
        const timeout = setTimeout(() => controller.abort('timeout'), 90_000);
        try {
          const result = await runKnowledgeAgent({
            knowledge, model, onProgress, question: text, signal: controller.signal,
            history: knowledgeHistory(previous.filter(message => !message.butler), session),
          });
          controller.signal.throwIfAborted();
          if (!isCurrent()) throw Error('资料档案已切换，请重新提问');
          const reply: ChatMessage = { role: 'assistant', knowledgeSession: session, knowledgeTurnId: question.knowledgeTurnId, ...result };
          if (edit) {
            const latest = knowledgeTurn.readChatMessages?.() ?? chatMessages;
            if (!hasTarget(latest)) throw Error('原提问已不存在，请重新提问');
            const stamped = timestampChatMessage(reply);
            const removed = latest.slice(0, planningContextStart.current).filter(isTarget).length;
            planningContextStart.current -= removed;
            setChatMessages(current => {
              if (!hasTarget(current)) return current;
              return [...current.filter(message => !isTarget(message)), question, stamped];
            });
          } else {
            appendChatMessage(setChatMessages, reply);
          }
          feedback.answer();
        } catch (error) {
          if (controller.signal.reason === 'stop-generation' && isCurrent()) {
            if (!edit) setChatMessages(current => current.map(message => message === question
              ? { ...message, knowledgeStopped: true } : message));
            feedback.failed();
            showNotice('已停止生成');
            return;
          }
          if (!edit) setChatMessages(current => current.filter(message => message !== question));
          feedback.failed();
          const detail = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '') : '请稍后重试';
          showNotice(controller.signal.reason === 'timeout' ? '资料问答超时，请缩小检索范围后重试' : controller.signal.aborted ? '已取消资料问答' : `资料问答未完成，${detail}`);
          // An inline editor owns its draft. Never duplicate it in the independent composer.
          if (!edit?.inline && isCurrent() && (!controller.signal.aborted || controller.signal.reason === 'timeout')) {
            setChatInput(current => current || text);
          }
        } finally {
          clearTimeout(timeout);
          providerRequest.current = null;
          setCanCancelProvider(false);
        }
        return;
      }

      const agentClock = () => new Date().toISOString();
      const readAgentContext = getAgentContext(agentClock);
      const turnIntent = text === '继续查看' ? 'query' : routeConversationIntent(text, planningDialogue.current);
      const dialogue = planningDialogue.current;
      const leavePlanning = /只是想聊|只想聊|先别排.*聊/.test(text);
      let continuation: string | undefined;
      if (aiReady && !leavePlanning && (['support', 'advice', 'chat'].includes(turnIntent) || dialogue && turnIntent === 'unknown')) {
        const detail = await readDetail();
        const history = nextMessages.slice(-12)
          .map(message => ({ role: message.role, text: chatMessageContext(message, message.text) }));
        const raw = await ask(JSON.stringify(history), conversationTurnInstructions(detail, turnIntent, dialogue));
        const result = parseConversationResult(raw, [text], [], requestDate, { intent: turnIntent, dialogue });
        if (!result.continuation) {
          appendChatMessage(setChatMessages, { role: 'assistant', text: result.reply });
          feedback.answer();
          return;
        }
        continuation = result.continuation;
      }
      if (aiReady && !continuation && ((!desktop && turnIntent === 'query') || needsInterpretation(text, turnIntent, Boolean(dialogue), studyTasks, leavePlanning))) {
        await saveQueue.current;
        const baseRevision = calendarRevision.current;
        const tasks = await readCaptureTasks();
        const snapshot = getAiScheduleSnapshot();
        const detail = await readDetail();
        const facts = {
          date: requestDate, timeZone: 'Asia/Shanghai', clock: shanghaiClock(requestedAt),
          schedule: scheduleContext(snapshot.courses, snapshot.events, requestedAt, annotations),
          sections: slotTimes.map((slot, index) => ({ row: index + 1, ...slot })),
          courses: taskCourses, tasks: tasks.map(({ id, title, dueAt, courseKey, status, estimatedMinutes }) => ({ id, title, dueAt, courseKey, status, estimatedMinutes })),
          currentTaskId: taskReferenceUnclear.current ? null : capturedTaskId.current ?? aiSchedulingTaskId,
          unresolvedTarget: taskReferenceUnclear.current, pendingTask: taskCapture?.draft,
          pendingChoice: pendingTaskAction?.candidates.map(task => task.id),
          proposal: dialogue?.selectedFocus || batchActions.some(action => localFocusText.test(action.note ?? '')) ? [] : batchActions,
          dialogue: modelPlanningContext(dialogue), responseDetail: detail,
          history: nextMessages.slice(-12, -1).map(message => ({ role: message.role, text: chatMessageContext(message, message.text) })),
          message: text,
        };
        const raw = await ask(JSON.stringify(facts), interpretationInstructions);
        const turn = interpretTurn(raw, requestDate, taskCourses, effectiveCourses(snapshot.courses, annotations));
        const respond = (reply: string) => appendChatMessage(setChatMessages, { role: 'assistant', text: reply });
        if (turn.kind === 'reply') {
          const checked = parseConversationResult(JSON.stringify({intent:'chat',reply:turn.text,actions:[]}), [text], [], requestDate, {intent:'chat',dialogue:null});
          respond(checked.reply);
        } else if (turn.kind === 'homeworkQuery') {
          capturedTaskId.current = null;
          setAiSchedulingTaskId(null);
          respond(queryHomeworkTasks(turn.overdueOnly ? '逾期' : '近期', await readCaptureTasks(), agentClock(), taskCourses));
        } else if (turn.kind === 'capture') {
          const duplicates = taskDuplicates(turn.draft, await readCaptureTasks());
          setPendingTaskAction(null);
          if (duplicates.existing) acknowledgeCapturedTask(duplicates.existing);
          else {
            setTaskCapture({draft:turn.draft,similar:duplicates.similar});
            setTaskCaptureError('');
            respond('请核对任务名称、课程和截止日期后登记。');
          }
        } else if (turn.kind === 'deadline' || turn.kind === 'complete') {
          const target = (await readCaptureTasks()).find(task => task.id === turn.taskId);
          const original = tasks.find(task => task.id === turn.taskId);
          if (!target || !original || JSON.stringify(original) !== JSON.stringify(target))
            throw Error('任务不存在或在对话期间已更改，请重新核对');
          if (turn.kind === 'complete') {
            setTaskCapture(null);
            setTaskActionError('');
            setPendingTaskAction({kind:'complete',input:text,candidates:[target]});
            respond('请选择下方任务确认完成。');
          } else {
            const {title,note,source,courseKey,project,priority,estimatedMinutes} = target;
            setPendingTaskAction(null);
            setTaskCaptureError('');
            setTaskCapture({draft:normalizeTaskDraft({title,note,source,courseKey,project,priority,estimatedMinutes,dueAt:turn.dueAt}),editing:target,similar:[]});
            respond('请核对新的截止时间。');
          }
        } else if (turn.kind === 'cancel') {
          if (pendingTaskAction || taskCapture) { setPendingTaskAction(null); setTaskCapture(null); }
          else if (batchActions.length && !(await rejectBatch())) throw Error('草案取消失败，请重试');
          respond('已结束本次草案操作。');
        } else if (turn.kind === 'calendar') {
          const known = [...facts.proposal, ...snapshot.events.map(item => ({...item,type:'upsert' as const}))];
          const result = parseConversationResult(turn.raw, nextMessages.filter(message => message.role === 'user').map(message => message.text), known, requestDate,{intent:'plan',dialogue:null});
          assertCurrentPlanningResponse(result.actions,text,requestedAt,new Date());
          if (result.actions.length === 1) {
            const action = result.actions[0];
            if (action.type === 'upsert' && !action.id && action.kind !== 'travel')
              throw Error('普通单项安排需要明确日期、起点或可用窗口，以及时长');
          }
          if (result.actions.length) await stageActions(result.actions,baseRevision,null);
          respond([result.reply,result.question].filter(Boolean).join('\n'));
        } else {
          if (!readAgentContext) throw Error('请在桌面应用中核对正式课表和可用时间');
          if (taskCapture || pendingTaskAction) throw Error('请先确认或取消当前任务操作');
          const selected = turn.request.constraints.selectedTaskIds;
          if (selected.some(id => !tasks.some(task => task.id === id))) throw Error('请核对选择的任务');
          if (turn.newTask && taskDuplicates(turn.newTask,tasks).similar.length) throw Error('存在相似任务，请先选择已有任务或单独确认登记');
          const result = await planInterpreted(turn.request, turn.newTask, readAgentContext, agentClock);
          if (!result.handled) throw Error('当前安排无法核对');
          if (result.status === 'proposal') {
            if (result.input.expectedRevision !== baseRevision) throw Error('读取期间日程有变化，请重新核对');
            await stageActions(result.input.actions,result.input.expectedRevision,result.input.taskId,result.basis,result.input.newTask);
            setAiSchedulingTaskId(result.input.taskId);
          }
          respond(result.reply);
        }
        feedback.answer();
        return;
      }
      const operations = taskOperations(text);
      if (pendingTaskAction && /^(?:取消(?:本次操作)?|算了|先不改了|先不完成)[。！!\s]*$/.test(text)) {
        setPendingTaskAction(null); setTaskActionError('');
        appendChatMessage(setChatMessages, { role: 'assistant', text: '已取消本次任务操作。' });
        feedback.answer();
        return;
      }
      if (turnIntent === 'task_capture' || operations.query || operations.complete || operations.reviseDeadline && (!planningDialogue.current || capturedTaskId.current || taskReferenceUnclear.current || /作业|任务|待办/.test(text) || studyTasks.some(task => text.includes(task.title)))) {
        const tasks = await readCaptureTasks();
        if (operations.query) {
          const reference = resolveTaskReference(text, tasks, capturedTaskId.current, taskReferenceUnclear.current);
          const reply = queryTasks(text, tasks, capturedTaskId.current, agentClock(), taskCourses, taskReferenceUnclear.current);
          capturedTaskId.current = operations.homeworkQuery ? null : reference.target?.id ?? null;
          taskReferenceUnclear.current = !operations.homeworkQuery && !reference.target;
          setAiSchedulingTaskId(null);
          appendChatMessage(setChatMessages, { role: 'assistant', text: reply });
        } else if (operations.reviseDeadline || operations.complete) {
          if (taskCapture && !taskCapture.editing && /这份|这项|这个|它|老师把/.test(text)) throw new Error('这项任务还未登记，请先确认登记，或明确说出已有任务的名称');
          const reference = resolveTaskReference(text, tasks, capturedTaskId.current, taskReferenceUnclear.current);
          const kind = operations.complete ? 'complete' : 'deadline';
          if (reference.target) await performTaskAction(kind, text, reference.target);
          else if (reference.candidates.length) {
            capturedTaskId.current = null; taskReferenceUnclear.current = true; setAiSchedulingTaskId(null);
            setPendingTaskAction({ kind, input: text, candidates: reference.candidates }); setTaskActionError('');
            setTaskCapture(null); setTaskCaptureError('');
            appendChatMessage(setChatMessages, { role: 'assistant', text: '找到多个可能的任务，请在下方选择要操作的那一项。' });
          } else {
            capturedTaskId.current = null; taskReferenceUnclear.current = true; setAiSchedulingTaskId(null);
            throw new Error('没有找到明确的任务，请提供作业或任务名称');
          }
        } else {
          setPendingTaskAction(null); setTaskActionError('');
          const { draft, notices } = readTaskCaptureInput(text, agentClock(), taskCourses);
          const duplicates = taskDuplicates(draft, tasks);
          if (duplicates.existing) acknowledgeCapturedTask(duplicates.existing);
          else {
            setTaskCapture({ draft, similar: duplicates.similar }); setTaskCaptureError('');
            appendChatMessage(setChatMessages, { role: 'assistant', text: `请确认登记“${draft.title}”，${deadlineLabel(draft.dueAt)}。${notices.join(' ')}` });
          }
        }
        feedback.answer();
        return;
      }
      if (taskCapture && /^(?:取消(?:登记|记录|任务登记)?|先不记了)[。！!\s]*$/.test(text)) {
        setTaskCapture(null); setTaskCaptureError('');
        appendChatMessage(setChatMessages, { role: 'assistant', text: '已取消本次任务登记，没有新增任务。' });
        feedback.answer();
        return;
      }
      if (taskCapture && turnIntent === 'plan' && refersToCurrentTask(text)) {
        appendChatMessage(setChatMessages, { role: 'assistant', text: '请先确认任务登记，再继续为这项任务排期。' });
        feedback.answer();
        return;
      }
      if (turnIntent === 'plan' && refersToCurrentTask(text) && taskReferenceUnclear.current)
        throw new Error('当前任务指代不明确，请先说出要安排的任务名称，或从任务板选择');
      const responseDetail = await readDetail();
      const agentOptions = {
        calendarPage: page,
        askForMissingDuration: true,
        now: agentClock, selectedTaskIds: capturedTaskId.current && refersToCurrentTask(text) ? [capturedTaskId.current] : aiSchedulingTaskId ? [aiSchedulingTaskId] : [],
        dialogue: capturedTaskId.current && refersToCurrentTask(text) ? null : planningDialogue.current,
        hasPendingProposal: batchActions.length > 0,
        responseDetail, readFocusPreference,
        readMemoryContext: desktop?.getPlanningMemoryContext,
        readContext: async (query: Parameters<NonNullable<typeof readAgentContext>>[0]) => {
          await saveQueue.current;
          if (!hydrated || saveError) throw new Error('当前数据尚未可靠保存');
          if (!readAgentContext) throw new Error('请在桌面应用中使用规划');
          const generation = saveGeneration.current;
          const facts = await readAgentContext(query);
          if (facts.calendar && facts.calendar.calendarRevision !== calendarRevision.current && desktop) {
            // Only refresh after all local business edits were saved. A concurrent edit aborts recovery.
            await refreshAgenda(facts.calendar.calendarRevision, generation);
          }
          return facts;
        },
      };
      const handleAgentResult = async (agent: PlanningServiceResult) => {
        if (!agent.handled) return false;
        const previousPlanningDialogue = planningDialogue.current;
        if ('dialogue' in agent) { planningDialogue.current = agent.dialogue ?? null; setPlanningCanContinue(Boolean(agent.dialogue)); }
        const changed = 'dialogue' in agent && (agent.status === 'proposal' || JSON.stringify(agent.dialogue) !== JSON.stringify(previousPlanningDialogue));
        if (changed && batchActions.length) {
          // Changed requirements must not leave an older, still-confirmable candidate behind.
          proposalLock.current = true;
          planningDialogue.current = invalidatePlanningDraft(planningDialogue.current, 'regenerate');
          try {
            await draftQueue.current.catch(() => {});
            if (desktop && pendingProposalId) await desktop.rejectPlanProposal(pendingProposalId);
            setBatchActions([]); setPendingProposalId(null); setProposalTaskDraft(null); setProposalOverlaps(null);
            pendingProposalBasis.current = undefined;
          } catch (error) {
            setProposalError('草案依据已变化，旧草案未能撤销；请先取消旧草案后继续。');
            throw error;
          } finally { proposalLock.current = false; }
        }
        if (agent.status === 'cancelled') {
          planningContextStart.current = messages.length;
          setAiSchedulingTaskId(null);
          setProposalError('');
        }
        characterPlanning = !['task_summary', 'query', 'cancelled'].includes(agent.status);
        if (agent.status === 'proposal') {
          planningDialogue.current = invalidatePlanningDraft(agent.dialogue ?? null, 'regenerate');
          const proposalId = await stageActions(agent.input.actions, agent.input.expectedRevision, agent.input.taskId, agent.basis, agent.input.newTask, changed);
          if (agent.dialogue?.draft) planningDialogue.current = { ...agent.dialogue, draft: { ...agent.dialogue.draft, status: 'pending', ...(proposalId ? { proposalId } : {}) } };
          setAiSchedulingTaskId(agent.input.taskId);
          feedback.planPrepared();
        }
        if (agent.status === 'no_solution' || agent.status === 'replan_required') feedback.planFailed();
        appendChatMessage(setChatMessages, { role: 'assistant', text: agent.reply });
        feedback.answer();
        return true;
      };
      const agent = await runPlanningAgent(continuation ?? text, agentOptions);
      if (calendarPage) calendarPage.current = agent.nextPage;
      if (await handleAgentResult(agent)) return;
      if (aiNeedsKey) showNotice('尚未填写 DeepSeek API Key，当前使用本地建议');
      appendChatMessage(setChatMessages, { role: 'assistant', text: localConversationReply(turnIntent) });
      feedback.answer();

    } catch (error) {
      if (characterPlanning) feedback.planFailed();
      feedback.failed();
      const failureMessage: ChatMessage = {
        role: 'assistant',
        text: error instanceof ConversationResponseError ? error.message : `这次没有生成新安排。${error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '') : '请求暂时不可用'}。${planningDialogue.current ? '原任务和排期要求已保留，可以直接继续补充或重试。' : '已有日程保持不变，可以重试。'}`,
      };
      appendChatMessage(setChatMessages, failureMessage);
      if (!planningDialogue.current) setAiSchedulingTaskId(null);
    } finally {
      setChatBusy(false);
    }

}
