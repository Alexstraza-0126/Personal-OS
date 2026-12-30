import { interval } from '../modules/calendar/domain.mjs';
import type { PlanAction } from '../lib/personal-os-model';
import type { AgentProposalBasis, PlanningDialogue } from '../lib/agent';
import type { TaskDraft } from '../modules/tasks/domain.mjs';

export type ButlerProposalPayload = Readonly<{
  input: Readonly<{
    actions: PlanAction[];
    expectedRevision: number;
    taskId: string | null;
    newTask?: TaskDraft;
  }>;
  basis: AgentProposalBasis;
}>;

export type ButlerProposalHandoffPorts = Readonly<{
  stageActions: (
    actions: PlanAction[],
    expectedRevision?: number,
    taskId?: string | null,
    basis?: AgentProposalBasis,
    newTask?: TaskDraft,
  ) => Promise<unknown>;
  setAiSchedulingTaskId: (taskId: string | null) => void;
  planningDialogue: { current: PlanningDialogue | null };
  setPlanningCanContinue: (canContinue: boolean) => void;
}>;

/**
 * Stage a Butler proposal into the host confirmation surface.
 * Clears stale ordinary-chat planning dialogue only after staging succeeds so a
 * failed stage never discards an in-progress ordinary-chat planning session.
 */
export async function stageButlerProposal(
  { input, basis }: ButlerProposalPayload,
  ports: ButlerProposalHandoffPorts,
): Promise<void> {
  await ports.stageActions(
    input.actions,
    input.expectedRevision,
    input.taskId,
    basis,
    input.newTask,
  );
  ports.planningDialogue.current = null;
  ports.setPlanningCanContinue(false);
  ports.setAiSchedulingTaskId(input.taskId);
}

export function assertProposalConfirmable(
  options: Readonly<{
    dialogue: PlanningDialogue | null;
    proposalErrorInvalid: boolean;
    saveError: string;
    batchActions: readonly PlanAction[];
    indices: readonly number[];
  }>,
): void {
  if (
    options.dialogue?.draft?.status === 'invalid' ||
    options.proposalErrorInvalid
  ) {
    throw new Error(
      '草案已失效，原要求仍保留。请补充新的条件或回复“重新生成”，重新核对后再确认。',
    );
  }
  if (options.saveError) {
    throw new Error('当前修改尚未保存，请先处理保存提示');
  }
  const deadline = options.dialogue?.dueAt;
  if (
    deadline &&
    options.indices.some(
      (index) =>
        options.batchActions[index].type === 'upsert' &&
        interval(options.batchActions[index]).end > Date.parse(deadline),
    )
  ) {
    throw new Error(
      '安排超出这次明确的截止时间，请调整草案时间或在对话中修改截止要求。',
    );
  }
}
