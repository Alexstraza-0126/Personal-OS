import { bindPlanningFacts, type PlanningFactsQuery } from '../shared/contracts/planning-facts';
import type { ModuleManifest, StandaloneModule } from '../shared/contracts/renderer-module';
import { focusReview } from '../modules/focus-review/manifest';
import { suggestions } from '../modules/suggestions/manifest';
import { preferences } from '../modules/preferences/manifest';
import { assistant } from '../modules/assistant/manifest';
import { personalTools } from '../modules/personal-tools/manifest';
import { character } from '../modules/character/manifest';
import { calendar } from '../modules/calendar/manifest';
import { tasks } from '../modules/tasks/manifest';

// Explicit renderer registrations. Electron Main remains the owner of legacy services.
import { knowledge } from '../modules/knowledge/manifest';

import { fitness } from '../modules/fitness/manifest';

import { nutrition } from '../modules/nutrition/manifest';

// Add self-contained modules here once for navigation, dashboard, preview and local AI context.
export const standaloneModules: readonly StandaloneModule[] = [];

export const rendererModules = { personalTools, character, calendar, tasks, knowledge, fitness, nutrition, assistant, preferences, suggestions, focusReview } as const;

export const manifests: readonly ModuleManifest[] = [...Object.values(rendererModules), ...standaloneModules];
export function registeredPlanningFacts<T>(read: (query: PlanningFactsQuery) => Promise<T>) {
  return bindPlanningFacts(manifests.flatMap(module => module.planningFacts ?? []), read);
}
