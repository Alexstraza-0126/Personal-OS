import type { AssignmentTaskApi, AssignmentTaskPreparation } from '../contracts/tasks/assignment-task-types';

/** A read never creates a second task or transfers a prior duplicate confirmation. */
export async function recheckAssignment(api: Pick<AssignmentTaskApi, 'prepare'>, sectionId: string,
  previous: AssignmentTaskPreparation) {
  const current = await api.prepare(sectionId);
  if (current.source.fileHash !== previous.source.fileHash ||
      current.source.sectionFingerprint !== previous.source.sectionFingerprint ||
      current.source.sectionId !== previous.source.sectionId) {
    throw new Error('作业来源已变化。请先核对原件及任务板，当前草稿已保留。');
  }
  return current;
}
