import type { AgentModel } from '../../../shared/ai-provider/agent-model';
import { roles } from './contracts';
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
  const valid = async (scope: Scope) => {
    if (!session.current()) return false;
    if (scope.revision) {
      const check = await session.ports().knowledge?.checkKnowledgeContext({ citationIds: [], sources: [] });
      if (check?.accessRevision !== scope.revision) return false;
    }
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
