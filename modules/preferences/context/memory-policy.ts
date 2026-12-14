import type { AgentIntent } from '../../../lib/agent/request-types';
import { MemoryContextError } from './memory-context-types';
import type { MemoryContextPolicy } from './memory-context-types';

/** Fixed application policy; neither a request nor saved Memory can extend this allowlist. */
export function getMemoryPolicy(intent: AgentIntent): MemoryContextPolicy {
  switch (intent) {
    case 'schedule_planning':
      return Object.freeze({ intent, allowedKeys: Object.freeze(['preferred_planning_window', 'preferred_focus_minutes'] as const) });
    case 'task_organization':
    case 'general_chat':
    case 'unknown':
      return Object.freeze({ intent, allowedKeys: Object.freeze([]) });
    default:
      throw new MemoryContextError('INVALID_INPUT', '不支持的 Memory Context 意图');
  }
}
