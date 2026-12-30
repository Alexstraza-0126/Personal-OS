import type { AgentModel } from '../../../shared/ai-provider/agent-model';
import { interval } from '../../calendar/domain.mjs';
import { ContextReadError, readMetadata } from '../planning/context-validation';
import {
  assertPlanningMemoryCurrent,
  MEMORY_PROPOSAL_NOTE_PREFIX,
  PlanningMemoryError,
  validatePlanningMemoryBasis,
} from '../planning/memory/index';
import { readTaskContext } from '../planning/task-read-adapter';
import { roles, type Proposal } from './contracts';
import { askButler } from './handoff';
import { routeButler } from './router';
import { ButlerRuntime, type Dependency, type RuntimePorts, type Scope } from './runtime';
import { authorizedRoles, executeSpecialist, type SpecialistPorts } from './specialists';

export type Session = Pick<RuntimePorts, 'current' | 'change' | 'message' | 'event'> & {
  ports: () => SpecialistPorts;
};

function requireAccess(allowed: unknown): asserts allowed {
  if (!allowed) throw new Error('资料或授权已变化，请重新查询。');
}

function fitsDueAt(actions: Proposal['input']['actions'], dueAt: string): boolean {
  const deadline = Date.parse(dueAt);
  for (const action of actions) {
    if (action.type !== 'upsert') continue;
    try {
      if (interval(action).end > deadline) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// Mirror desktop/main.cjs assertProposalBasis so stale calendar/task/memory drafts return false
// deterministically while transient read failures still reject for retry.
async function proposalValid(proposal: Proposal, session: Session): Promise<boolean> {
  const { input, basis } = proposal;
  const taskId = input?.taskId || null;
  if (!input || !basis || !Array.isArray(input.actions)
    || !Number.isSafeInteger(basis.expectedRevision) || basis.expectedRevision < 0
    || input.expectedRevision !== basis.expectedRevision
    || basis.taskId !== taskId
    || (basis.taskId === null
      ? basis.taskRevision !== null
      : typeof basis.taskId !== 'string' || !basis.taskId.trim()
        || typeof basis.taskRevision !== 'number' || !Number.isSafeInteger(basis.taskRevision) || basis.taskRevision < 0)) {
    return false;
  }
  if (basis.memory === undefined) {
    if (input.actions.some(action => typeof action.note === 'string' && action.note.startsWith(MEMORY_PROPOSAL_NOTE_PREFIX))) {
      return false;
    }
  } else {
    try {
      validatePlanningMemoryBasis(basis.memory);
    } catch {
      return false;
    }
  }
  const ports = session.ports();
  if (!ports.readContext) return false;
  const snapshots = await ports.readContext({
    requiredContext: basis.taskId === null ? ['calendar'] : ['calendar', 'tasks'],
    selectedTaskIds: basis.taskId === null ? [] : [basis.taskId],
  });
  if (!session.current()) return false;
  if (!snapshots?.calendar) throw new ContextReadError('INCOMPLETE_SNAPSHOT', '缺少日程快照');
  const calendar = readMetadata(snapshots.calendar);
  if (calendar.source !== 'desktop' || calendar.calendarRevision !== basis.expectedRevision) return false;
  if (basis.taskId !== null) {
    if (!Array.isArray(snapshots.calendar.events)) throw new ContextReadError('INVALID_INPUT', '缺少完整的日程事件列表');
    if (!snapshots.tasks) throw new ContextReadError('INCOMPLETE_SNAPSHOT', '缺少任务快照');
    const taskMeta = readMetadata(snapshots.tasks);
    if (taskMeta.source !== calendar.source || taskMeta.calendarRevision !== calendar.calendarRevision
      || taskMeta.capturedAt !== calendar.capturedAt) {
      throw new ContextReadError('INCOMPLETE_SNAPSHOT', '日历和任务快照不一致');
    }
    let task;
    try {
      const tasks = readTaskContext(snapshots.tasks, { taskIds: [basis.taskId], includeCompleted: true, limit: 1 });
      if (!tasks.complete || tasks.truncated || tasks.tasks.length !== 1) {
        throw new ContextReadError('INCOMPLETE_SNAPSHOT', '所选任务数据不完整');
      }
      task = tasks.tasks[0];
    } catch (error) {
      if (error instanceof ContextReadError && error.code === 'MISSING_TASK') return false;
      throw error;
    }
    if (task.revision === null || task.calendarBlockIds === null
      || task.revision !== basis.taskRevision
      || !['inbox', 'ready', 'in_progress'].includes(task.status)
      || task.remainingMinutes === 0
      || task.calendarBlockIds.length > 0
      || task.legacyScheduledEventId !== null
      || snapshots.calendar.events.some(event => event?.taskId === task.id)) {
      return false;
    }
    if (task.dueAt !== null && !fitsDueAt(input.actions, task.dueAt)) return false;
  }
  if (basis.memory !== undefined) {
    const readMemory = session.ports().readMemoryContext;
    if (!readMemory) return false;
    const memory = await readMemory();
    if (!session.current()) return false;
    try {
      assertPlanningMemoryCurrent(basis.memory, memory);
    } catch (error) {
      if (error instanceof PlanningMemoryError && error.code === 'REPLAN_REQUIRED') return false;
      throw error;
    }
  }
  return session.current();
}

// Reconstruct evidence from live citations. Never pass a historical answer that may
// also contain unquoted evidence from a directory that has since been disabled.
async function inputs(sources: Dependency[], ports: SpecialistPorts) {
  const scope: Scope = { health: sources.some(source => source.scope.health) };
  const dependencies = [];
  for (const source of sources) {
    const answer = source.result.knowledge;
    let text = source.result.text;
    let revision = source.scope.revision;
    if (answer) {
      const citationIds = answer.citations.map(c => c.citationId);
      const check = await ports.knowledge?.checkKnowledgeContext({ citationIds, sources: [] });
      requireAccess(check?.accessRevision);
      if (citationIds.length) {
        const live = new Map(check.validCitations.map(item => [item.citationId, item.text]));
        requireAccess(citationIds.every(id => live.get(id)));
        text = citationIds.map(id => live.get(id)).join('\n');
      } else {
        requireAccess(answer.knowledgeRevision === check.accessRevision);
      }
      revision = check.accessRevision;
    }
    if (revision) {
      requireAccess(!scope.revision || scope.revision === revision);
      scope.revision = revision;
    }
    dependencies.push({ role: source.role, text: text.slice(0, 1600) });
  }
  return { dependencies, scope };
}

export function createButler(session: Session) {
  const valid = async (scope: Scope, proposal?: Proposal) => {
    if (!session.current()) return false;
    if (scope.revision) {
      const check = await session.ports().knowledge?.checkKnowledgeContext({ citationIds: [], sources: [] });
      if (check?.accessRevision !== scope.revision) return false;
    }
    if (!session.current() || (scope.health && session.ports().health?.().shareHealth !== true)) return false;
    if (proposal && !await proposalValid(proposal, session)) return false;
    return session.current() && (!scope.health || session.ports().health?.().shareHealth === true);
  };
  return new ButlerRuntime({
    ...session, valid,
    route: (input, signal) => routeButler(input, session.ports().model, signal),
    async transfer(request, signal) {
      const ports = session.ports();
      const eligible = (request.tool ? authorizedRoles(request.tool) : roles).filter(role =>
        role !== request.job.role && (role !== 'health' || ports.health?.().shareHealth === true)
        && (role !== 'knowledge' || !!ports.knowledge));
      return askButler({ ...request, eligible }, ports.model, signal);
    },
    async execute(input, sources) {
      const ports = session.ports();
      const { dependencies, scope } = await inputs(sources, ports);
      if (input.role === 'health') scope.health = true;
      const model: AgentModel = async (messages, tools, signal, revision) => {
        requireAccess(await valid(scope));
        requireAccess(!revision || !scope.revision || scope.revision === revision);
        signal.throwIfAborted();
        // The desktop host checks the revision again immediately before transmission.
        return ports.model(messages, tools, signal, revision ?? scope.revision);
      };
      const result = await executeSpecialist({ ...input, dependencies }, {
        ...ports, model, health: () => {
          const health = session.ports().health?.();
          requireAccess(health);
          return health;
        },
      });
      if (result.type === 'result' && result.knowledge) scope.revision = result.knowledge.knowledgeRevision;
      if (result.type !== 'error') requireAccess(await valid(scope));
      return { result, scope };
    },
  });
}
