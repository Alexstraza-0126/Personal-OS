import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { HealthPanel } from './renderer';

const page = {
  id: 'fitness.training',
  title: '健身',
  load: async () => ({ default: (await import('./renderer')).HealthPanel }),
} satisfies RendererContribution<ComponentProps<typeof HealthPanel>>;

export const fitness = {
  id: 'fitness', contractVersion: 1, requires: [], optional: ['calendar'],
  pages: [page], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
