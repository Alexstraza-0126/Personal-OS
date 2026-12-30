import { composePlanningContext } from '../context-policy';
import { freezeContext } from '../context-validation';
import { routeAgentIntent, routeConversationIntent } from '../intent-router';
import { createPlanningRequest } from '../planning-request';
import { planRequest } from '../planner/planning-engine';
import { prepareProposalInput } from '../proposal/proposal-adapter';
import type { PlanningServiceOptions, PlanningServiceResult } from './types';
import {
  applyPlanningMemory,
  canUseScheduleMemory,
  assertPlanningMemoryCurrent,
  validatePlanningMemoryBasis,
  MEMORY_PROPOSAL_NOTE_PREFIX,
  PlanningMemoryError,
} from '../memory/index';
import type { PlanningInfluence } from '../memory/index';
import {
  matchTaskGoal,
  readNewTaskGoal,
} from '../../../tasks/domain.mjs';
import {
  dialogueRequestOptions,
  isPlanningFollowup,
  updatePlanningDialogue,
  resolveDialogueChoice,
  type FocusPreference,
  type PlanningDialogue,
} from './planning-dialogue';
import { queryCalendar } from './calendar-query';
import { taskOperations } from '../task-intent';
import { hasNewWorkToPlan, readCaptureDraft, queryTasks } from './task-capture';

function sameFocus(a?: FocusPreference | null, b?: FocusPreference | null): boolean {
  return !!a && !!b && a.minutes === b.minutes && a.basis.preferenceId === b.basis.preferenceId
    && a.basis.generation === b.basis.generation && a.basis.revision === b.basis.revision;
}

/** Application orchestration only. Ordinary Chat remains owned by the existing caller. */
export async function runPlanningAgent(
  input: string,
  options: PlanningServiceOptions,
): Promise<PlanningServiceResult> {
  if (input.trim() === '继续查看') return queryCalendar(input, options);
  const conversational = Object.hasOwn(options, 'dialogue');
  const turn = routeConversationIntent(input, options.dialogue);
  const followup = conversational && turn === 'revise';
  let dialogue: PlanningDialogue | null = options.dialogue ?? null;
  if (turn === 'task_capture') return freezeContext({ handled: false });
  if (turn === 'query') {
    if (!taskOperations(input).query) return queryCalendar(input, options);
    try {
      const facts = await options.readContext({ requiredContext: ['tasks'], selectedTaskIds: [] });
      if (!facts.tasks || facts.tasks.format !== 'records') throw new Error('missing tasks');
      return { handled: true, status: 'query', reply: queryTasks(input, facts.tasks.tasks.map(task => ({ ...task, note: '', createdAt: '' })), options.selectedTaskIds?.[0]) };
    } catch { return { handled: true, status: 'error', reply: '暂时无法读取可靠的任务记录，请稍后查询。' }; }
  }
  if (taskOperations(input).reviseDeadline && !dialogue) return freezeContext({ handled: false });
  if (
    conversational &&
    (turn === 'cancel' || turn === 'chat' && /只是想聊|只想聊|先别排/.test(input))
  )
    return freezeContext({
      handled: true,
      status: 'cancelled',
      reply: turn === 'chat' ? '好，我们先聊聊。你想从哪里说起？' : '已结束这次排期讨论，没有保存新日程。',
      dialogue: null,
    });
  if (['chat', 'support', 'advice', 'unknown'].includes(turn)) return freezeContext({ handled: false });
  let intent;
  try {
    intent = routeAgentIntent(input).intent;
  } catch {
    return freezeContext({ handled: false });
  }
  if (followup || conversational && isPlanningFollowup(input)) intent = 'schedule_planning';
  if (intent !== 'schedule_planning' && intent !== 'task_organization')
    return freezeContext({ handled: false });
  const reply = (
    status: Exclude<
      Extract<PlanningServiceResult, { handled: true }>['status'],
      'proposal'
    >,
    text: string,
  ): PlanningServiceResult => {
    if (dialogue && conversational && intent === 'schedule_planning' && status !== 'blocked') {
      dialogue = {
        ...dialogue,
        draft: dialogue.draft ? { ...dialogue.draft, status: 'invalid' } : null,
        pendingQuestion: status === 'clarification'
          ? dialogue.pendingQuestion?.message === text ? dialogue.pendingQuestion : { kind: 'constraint', message: text }
          : status === 'error' || status === 'replan_required' ? dialogue.pendingQuestion : null,
        recovery: status === 'no_solution' ? 'adjust_constraints'
          : status === 'error' || status === 'replan_required' ? 'refresh_facts' : null,
      };
    }
    return freezeContext({
      handled: true,
      status,
      reply: text,
      ...(conversational ? { dialogue } : {}),
    });
  };
  if (intent === 'schedule_planning' && options.hasPendingProposal && !followup)
    return reply('blocked', '请先确认或取消当前草案，再生成新的安排。');
  try {
    let capturedSelection: string[] | null = null;
    let newWork: ReturnType<typeof readNewTaskGoal> = null;
    try {
      newWork =
        followup && dialogue?.newTask
          ? { draft: dialogue.newTask, planningGoal: dialogue.goal }
          : intent === 'schedule_planning'
            ? readNewTaskGoal(input, options.now())
            : null;
      if (!followup && conversational && (newWork || hasNewWorkToPlan(input))) {
        const facts = await options.readContext({ requiredContext: ['calendar', 'tasks'], selectedTaskIds: [] });
        if (!facts.tasks || facts.tasks.format !== 'records' || !facts.calendar) throw new Error('无法读取完整的任务和课程，请稍后重试');
        const courses = facts.calendar.courses.filter(course => course.name).map(course => ({ key: course.code?.trim() || course.name!.trim() || course.id, name: course.name! }));
        const draft = newWork?.draft ?? readCaptureDraft(input, options.now(), courses);
        const matches = facts.tasks.tasks.filter(task => task.title.normalize('NFKC') === draft.title.normalize('NFKC'));
        if (matches.length > 1) return reply('clarification', '有多个同名任务，请先在任务板选择要安排的一项。');
        if (matches.length === 1) {
          if (draft.dueAt && (!matches[0].dueAt || Date.parse(matches[0].dueAt) !== Date.parse(draft.dueAt))) return reply('clarification', '已有同名任务的截止日期不同，请先核对任务或修改截止日期。');
          capturedSelection = [matches[0].id];
          newWork = null;
        } else newWork = newWork ?? { draft, planningGoal: `帮我安排${draft.title}` };
      }
    } catch (error) {
      return reply(
        'clarification',
        error instanceof Error ? error.message : '请明确新任务信息。',
      );
    }
    let selectedTaskIds = capturedSelection ?? (conversational && dialogue && !followup ? [] : options.selectedTaskIds ?? []);
    // Explicit creation supersedes an earlier task selection retained by the chat.
    if (newWork) selectedTaskIds = [];
    if (conversational && intent === 'schedule_planning') {
      dialogue = updatePlanningDialogue(
        input,
        dialogue,
        selectedTaskIds,
        options.now(),
        followup,
      );
      if (!followup && isPlanningFollowup(input) && !selectedTaskIds.length) {
        dialogue.goal = '帮我安排';
        dialogue.pendingQuestion = { kind: 'target', message: '想安排哪项任务？时间要求已记下，只需要告诉我任务名称。' };
      }
      if (followup && options.dialogue?.pendingQuestion?.kind === 'target' && !isPlanningFollowup(input)) {
        const chosen = resolveDialogueChoice(input, options.dialogue);
        if (chosen) {
          dialogue.selectedTaskIds = [chosen];
          dialogue.pendingQuestion = null;
        } else if (!options.dialogue.pendingQuestion.options?.length) {
          dialogue.goal = `帮我安排${input}`;
          dialogue.pendingQuestion = null;
        }
      }
      if (followup && options.dialogue?.pendingQuestion?.kind === 'course') {
        const chosen = resolveDialogueChoice(input, options.dialogue);
        if (chosen) {
          dialogue.afterCourse = { id: chosen, title: null };
          dialogue.pendingQuestion = null;
        }
      }
      if (newWork && dialogue.dueAt && dialogue.dueAt !== options.dialogue?.dueAt)
        newWork = { ...newWork, draft: { ...newWork.draft, dueAt: dialogue.dueAt } };
      if (newWork)
        dialogue = {
          ...dialogue,
          goal: newWork.planningGoal,
          newTask: newWork.draft,
          selectedTaskIds: [],
        };
      selectedTaskIds = dialogue.selectedTaskIds;
      const issue = Object.values(dialogue.issues)[0];
      if (issue)
        return reply('clarification', `${issue} 已保留原任务和其他要求。`);
      if (!followup && dialogue.pendingQuestion?.kind === 'target' && !dialogue.afterCourse)
        return reply('clarification', dialogue.pendingQuestion.message);
    }
    let resolved =
      dialogue && conversational && intent === 'schedule_planning'
        ? dialogueRequestOptions(dialogue, options.now())
        : null;
    if (
      resolved?.deadline &&
      Date.parse(resolved.deadline) <= Date.parse(options.now())
    )
      return reply(
        'clarification',
        '截止时间已经过去，请确认新的截止日期；原任务仍保留。',
      );
    let request = createPlanningRequest(
      resolved ? dialogue!.goal : (newWork?.planningGoal ?? input),
      resolved?.options ?? {
        now: options.now(),
        constraints: { selectedTaskIds },
      },
    );
    if (resolved && dialogue && !dialogue.dailyWindow)
      request = freezeContext({
        ...request,
        constraints: { ...request.constraints, dailyWindow: null },
        clarifications: [
          ...request.clarifications.filter(item => item.field !== 'dailyWindow'),
          {
            field: 'dailyWindow',
            reason: 'missing',
            message: '尚未指定可安排时段。',
          },
        ],
        needsClarification: true,
      });
    let influence: PlanningInfluence | null = null;
    const readMemory = canUseScheduleMemory(request)
      ? options.readMemoryContext
      : undefined;
    if (readMemory) {
      try {
        influence = applyPlanningMemory(request, await readMemory());
        request = influence.request;
      } catch {
        throw new PlanningMemoryError(
          'INVALID_MEMORY',
          '无法读取可靠的排期偏好，请检查 Memory 设置后重试。',
        );
      }
    }
    if (resolved && !request.constraints.dailyWindow)
      request = freezeContext({
        ...request,
        constraints: {
          ...request.constraints,
          dailyWindow: { startTime: '00:00', endTime: '00:00' },
        },
        clarifications: request.clarifications.filter(
          (item) => item.field !== 'dailyWindow',
        ),
        needsClarification: request.clarifications.some(
          (item) => item.field !== 'dailyWindow',
        ),
      });
    if (intent === 'schedule_planning' && !resolved) {
      // Let the unchanged Planner produce questions before requesting any data.
      const preliminary = planRequest(
        request,
        { calendar: null, tasks: null },
        { now: options.now() },
      );
      if (preliminary.status === 'clarification_required') {
        return reply(
          'clarification',
          `${influence?.description ? `本次可参考${influence.description}。\n` : ''}${preliminary.questions.map((question) => question.message).join('\n')}\n请把目标、日期、时长和时段一起补全后发送，例如：帮我安排明天复习60分钟，09:00-12:00。`,
        );
      }
    } else if (request.needsClarification) {
      return reply(
        'clarification',
        request.clarifications[0].message,
      );
    }
    const snapshots = await options.readContext({
      requiredContext: request.requiredContext,
      selectedTaskIds: request.constraints.selectedTaskIds,
    });
    // Reuse this saved snapshot; task titles need not contain a special work keyword.
    if (
      intent === 'schedule_planning' &&
      !newWork &&
      !selectedTaskIds.length &&
      snapshots.tasks
    ) {
      const matches = matchTaskGoal(
        dialogue?.goal ?? input,
        snapshots.tasks.tasks,
      );
      if (matches.length > 1)
        return reply(
          'clarification',
          (() => {
            const choices = snapshots.tasks!.tasks.filter(task => matches.includes(task.id)).map(task => ({ id: task.id, label: task.title }));
            const message = `找到多个匹配任务，需要确定目标：${choices.map((item, index) => `${index + 1}. ${item.label}`).join('；')}。回复名称或序号即可。`;
            if (dialogue) dialogue = { ...dialogue, pendingQuestion: { kind: 'target', message, options: choices } };
            return message;
          })(),
        );
      if (matches.length === 1) {
        request = freezeContext({
          ...request,
          constraints: { ...request.constraints, selectedTaskIds: matches },
        });
        if (influence?.fallbackRequest)
          influence = {
            ...influence,
            fallbackRequest: freezeContext({
              ...influence.fallbackRequest,
              constraints: {
                ...influence.fallbackRequest.constraints,
                selectedTaskIds: matches,
              },
            }),
          };
      }
    }
    if (dialogue && (dialogue.pendingQuestion?.kind === 'target' || dialogue.goal === '帮我安排') && !request.constraints.selectedTaskIds.length) {
      const tasks = snapshots.tasks?.tasks.filter(task => !['done', 'cancelled', 'blocked'].includes(task.status)) ?? [];
      if (tasks.length === 1) {
        request = freezeContext({ ...request, constraints: { ...request.constraints, selectedTaskIds: [tasks[0].id] } });
        dialogue = { ...dialogue, pendingQuestion: null };
      } else {
        const choices = tasks.slice(0, 8).map(task => ({ id: task.id, label: task.title }));
        const message = choices.length ? `这次安排哪项任务？${choices.map((item, index) => `${index + 1}. ${item.label}`).join('；')}。回复名称或序号即可。` : '想安排什么事情？时间要求已记下，只需要补充名称。';
        dialogue = { ...dialogue, pendingQuestion: { kind: 'target', message, options: choices } };
        return reply('clarification', message);
      }
    }
    if (resolved && dialogue) {
      dialogue = {
        ...dialogue,
        selectedTaskIds: [...request.constraints.selectedTaskIds],
      };
      const task =
        snapshots.tasks?.format === 'records'
          ? snapshots.tasks.tasks.find(
              (item) => item.id === dialogue!.selectedTaskIds[0],
            )
          : undefined;
      resolved = dialogueRequestOptions(dialogue, options.now(), task);
      const offered = dialogue.offeredFocus;
      const selection = dialogue.selectedFocus;
      delete dialogue.offeredFocus;
      delete dialogue.selectedFocus;
      if (selection) {
        // A failed recheck must not leave a stale base for the next relative adjustment.
        dialogue.effectiveDurationMinutes = null;
        dialogue.draft = null;
      }
      if (options.askForMissingDuration && resolved.defaultDuration) {
        const preference = await options.readFocusPreference?.();
        const minutes = preference?.minutes;
        if (!preference || !minutes || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
          return reply('clarification', '这项安排需要多少分钟？');
        const choice = { minutes, basis: validatePlanningMemoryBasis(preference.basis) };
        if (!sameFocus(selection, choice) && (input.trim() !== '采用专注时长' || !sameFocus(offered, choice))) {
          dialogue.offeredFocus = choice;
          return reply('clarification', `这项安排需要多少分钟？回复“采用专注时长”可选用已保存的 ${minutes} 分钟，或直接告诉我时长。`);
        }
        // Do not persist this value as a manual constraint. Recheck the workload on each retry.
        dialogue.selectedFocus = choice;
        resolved = dialogueRequestOptions({ ...dialogue, durationMinutes: minutes }, options.now(), task);
      }
      dialogue = { ...dialogue, effectiveDurationMinutes: resolved.options.constraints!.durationMinutes! };
      if (
        resolved.deadline &&
        Date.parse(resolved.deadline) <= Date.parse(options.now())
      )
        return reply(
          'clarification',
          '任务截止时间已到，请确认是否需要更新截止日期；本次没有创建日程。',
        );
      request = createPlanningRequest(dialogue.goal, {
        ...resolved.options,
        constraints: {
          ...resolved.options.constraints,
          dailyWindow: request.constraints.dailyWindow!,
        },
      });
      if (influence?.fallbackRequest)
        influence = {
          ...influence,
          fallbackRequest: freezeContext({
            ...request,
            constraints: {
              ...request.constraints,
              dailyWindow: influence.fallbackRequest.constraints
                .dailyWindow ?? { startTime: '00:00', endTime: '00:00' },
            },
          }),
        };
    }
    let context = composePlanningContext(request, snapshots);
    if (intent === 'task_organization') {
      const tasks = context.tasks!;
      const labels = {
        inbox: '待安排',
        ready: '已安排',
        in_progress: '进行中',
        blocked: '受阻',
        done: '已完成',
        cancelled: '已取消',
      };
      const lines = tasks.tasks.map(
        (task, index) =>
          `${index + 1}. ${task.title} · ${labels[task.status]}${task.dueAt ? ` · 截止 ${task.dueAt}` : ''}`,
      );
      return reply(
        'task_summary',
        lines.length
          ? `当前待办：\n${lines.join('\n')}${tasks.truncated ? `\n本次显示 ${tasks.tasks.length}/${tasks.totalMatching} 项，请缩小范围后继续。` : ''}\n如需排期，请选择一个待办，再提供日期、时长和明确时段。`
          : '当前没有符合条件的未完成待办。',
      );
    }
    if (dialogue?.afterCourse && context.calendar) {
      const anchor = dialogue.afterCourse;
      const courses = context.calendar.events.filter(event => event.kind === 'course' && event.blocksTime
        && (anchor.id ? event.id === anchor.id : !anchor.title || event.title.includes(anchor.title)));
      if (courses.length !== 1) {
        const choices = courses.slice(0, 8).map(event => ({ id: event.id, label: `${event.title} ${event.date} ${event.startTime}` }));
        const message = courses.length
          ? `要放在哪门课之后？${choices.map((item, index) => `${index + 1}. ${item.label}`).join('；')}。回复序号即可。`
          : '当前日期范围内没有找到那门课，请补充课程名称或调整日期。';
        dialogue = { ...dialogue, pendingQuestion: { kind: 'course', message, options: choices } };
        return reply('clarification', message);
      }
      const course = courses[0];
      dialogue = { ...dialogue, afterCourse: { id: course.id, title: course.title } };
      // Apply the relation to the freshly read occurrence, while retaining the user's wider range.
      request = freezeContext({ ...request, timeframe: { ...request.timeframe!, startDate: course.date, endDate: course.date } });
      if (influence?.fallbackRequest) influence = { ...influence, fallbackRequest: freezeContext({ ...influence.fallbackRequest, timeframe: request.timeframe }) };
      context = composePlanningContext(request, snapshots);
    }
    const courseEnd = dialogue?.afterCourse?.id
      ? context.calendar?.events.find(event => event.id === dialogue!.afterCourse!.id)?.endAt : null;
    const notBefore = [dialogue?.notBefore, courseEnd].filter((value): value is string => !!value).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    let planned = planRequest(request, context, {
      weekendWindow: influence?.weekendWindow,
      now: options.now(),
      deadlineAt: resolved?.deadline,
      notBefore,
      excludedSlots: dialogue?.excludedSlots,
    });
    let relaxed = false;
    if (planned.status === 'no_solution' && influence?.fallbackRequest) {
      planned = planRequest(influence.fallbackRequest, context, {
        now: options.now(),
        deadlineAt: resolved?.deadline,
        notBefore,
        excludedSlots: dialogue?.excludedSlots,
      });
      relaxed = true;
    }
    if (planned.status === 'clarification_required')
      return reply(
        'clarification',
        planned.questions[0].message,
      );
    if (planned.status === 'no_solution')
      return reply(
        'no_solution',
        `${relaxed ? '常用时段及同一日期范围的其他窗口均未找到可行安排。\n' : ''}${planned.message} 可以换一天、调整时段${planned.reason === 'insufficient_contiguous_time' ? '或缩短时长' : ''}；只需说变化的条件，其他要求会保留。`,
      );
    if (planned.status !== 'candidate')
      return reply('error', '当前规划条件或数据不完整，请核对后重试。');
    if (
      newWork?.draft.dueAt &&
      Date.parse(newWork.draft.dueAt) < Date.parse(planned.plan.slots[0].endAt)
    )
      return reply(
        'no_solution',
        '所选执行时间超过新任务截止日期，请调整安排；本次没有创建任务或日程。',
      );
    const taskTitle =
      newWork?.draft.title ??
      context.tasks?.tasks.find((task) => task.id === planned.plan.taskId)
        ?.title;
    const converted = await prepareProposalInput(planned.plan, {
      readContext: options.readContext,
      now: options.now,
      ...(taskTitle
        ? { title: Array.from(taskTitle).slice(0, 120).join('') }
        : {}),
    });
    if (converted.status !== 'ready')
      return reply(
        converted.status === 'replan_required' ? 'replan_required' : 'error',
        `${converted.message} 原要求已保留，可以回复“重新生成”，我会重新读取当前日程和任务。`,
      );
    if (influence?.basis && readMemory) {
      try {
        assertPlanningMemoryCurrent(influence.basis, await readMemory());
      } catch {
        return reply(
          'replan_required',
          'Memory 偏好已变化或无法重新校验，请重新规划。',
        );
      }
    }
    // One Memory generation and revision cover all preferences, including any window read above.
    const focus = dialogue?.selectedFocus;
    if (focus && (!sameFocus(focus, await options.readFocusPreference?.()) ||
        (influence?.basis && (influence.basis.generation !== focus.basis.generation || influence.basis.revision !== focus.basis.revision)))) {
      return reply('replan_required', '专注时长偏好已变化，请重新规划。');
    }
    const memoryBasis = focus?.basis ?? influence?.basis;
    const windowExplanation = influence?.description
      ? relaxed
        ? `${influence.description}没有足够的可用窗口，已放宽偏好，在同一日期范围内选择其他空闲时间。`
        : `本次参考${influence.description}；你的当前要求和日程、任务信息优先，请核对后确认保存。`
      : '';
    const memoryExplanation = [windowExplanation, focus && `已按你本次选择的专注时长安排 ${focus.minutes} 分钟。`].filter(Boolean).join(' ');
    const proposalInput = memoryExplanation
      ? {
          ...converted.input,
          actions: converted.input.actions.map((action) => ({
            ...action,
            note: `${MEMORY_PROPOSAL_NOTE_PREFIX}${memoryExplanation}\n${action.note ?? ''}`,
          })),
        }
      : converted.input;
    const delayed =
      Date.parse(planned.plan.slots[0].startAt) >
      (Math.floor(Date.parse(options.now()) / 60000) + 1) * 60000;
    const dialogueExplanation = resolved
      ? `${resolved.defaultDuration ? '未记录预计时长，先沿用快速安排的 1 小时默认值，可在草案中调整。' : ''}${dialogue?.preferNow ? (delayed ? '当前连续空闲不足或不在指定时段，已避开课程和已有安排，选择最近的可用时段。' : '已检查当前课程和个人日程，优先从下一整分钟开始。') : '已检查课程和个人日程，选择可用时段。'}${resolved.deadline ? `截止按北京时间 ${new Date(Date.parse(resolved.deadline) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')} 核对。` : ''}\n`
      : '';
    if (dialogue) dialogue = {
      ...dialogue, pendingQuestion: null, recovery: null,
      draft: { status: 'candidate', startAt: planned.plan.slots[0].startAt, endAt: planned.plan.slots[0].endAt, durationMinutes: planned.plan.slots[0].durationMinutes },
    };
    const detail = options.responseDetail ?? 'standard';
    const summary = `已准备好 ${planned.plan.slots[0].durationMinutes} 分钟的安排草案，请在卡片中核对后确认。`;
    return freezeContext({
      handled: true,
      status: 'proposal',
      reply: `${detail === 'concise' ? '' : dialogueExplanation}${resolved?.defaultDuration && detail === 'concise' ? '暂按默认 1 小时安排。' : ''}${resolved && !dialogue?.dailyWindow && !memoryExplanation ? '未限定时段，按全天空闲查找；可以继续补充“上午”等偏好。\n' : ''}${memoryExplanation ? `${memoryExplanation}\n` : ''}${detail === 'detailed' ? `${planned.plan.slots[0].reason}\n按最早连续空闲选择；你可以继续改日期、时段或时长，修改后会重新核对。\n` : ''}${dialogue?.notBefore ? '已比上一方案至少延后半小时。' : ''}${summary}`,
      ...(conversational ? { dialogue } : {}),
      input: {
        ...proposalInput,
        ...(newWork ? { newTask: newWork.draft } : {}),
      },
      basis: {
        expectedRevision: converted.input.expectedRevision,
        taskId: converted.input.taskId,
        taskRevision: converted.validation.taskRevision,
        ...(memoryBasis ? { memory: memoryBasis } : {}),
      },
    });
  } catch (error) {
    if (error instanceof PlanningMemoryError)
      return reply(
        error.code === 'REPLAN_REQUIRED' ? 'replan_required' : 'error',
        error.message,
      );
    return reply(
      'error',
      conversational
        ? '这次没有生成新草案，原任务和要求已保留。请检查保存提示后回复“重试”，无需重发任务。'
        : '无法读取可靠的已保存数据，请检查保存提示或重新规划。桌面规划需要完整的日程与任务数据。',
    );
  }
}
