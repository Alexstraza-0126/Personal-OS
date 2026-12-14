import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { KnowledgeSettings } from './renderer';

const library = {
  id: 'knowledge.library',
  title: '资料库',
  load: async () => ({ default: (await import('./renderer')).KnowledgeSettings }),
} satisfies RendererContribution<ComponentProps<typeof KnowledgeSettings>>;

export const knowledge = {
  id: 'knowledge', contractVersion: 1, requires: [], optional: ['calendar', 'tasks'],
  pages: [library], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
