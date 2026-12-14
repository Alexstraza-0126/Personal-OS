import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { TaskBoard } from './renderer';

const board = {
  id: 'tasks.board',
  title: '任务板',
  load: async () => ({ default: (await import('./renderer')).TaskBoard }),
} satisfies RendererContribution<ComponentProps<typeof TaskBoard>>;

export const tasks = {
  id: 'tasks', contractVersion: 1, planningFacts: [{ id: 'tasks.facts', permission: 'read', context: 'tasks' }], requires: [], optional: ['calendar'],
  pages: [board], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
