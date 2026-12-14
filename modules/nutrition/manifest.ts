import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { NutritionDialog } from './renderer';

const page = {
  id: 'nutrition.meals',
  title: '饮食与营养',
  load: async () => ({ default: (await import('./renderer')).NutritionDialog }),
} satisfies RendererContribution<ComponentProps<typeof NutritionDialog>>;

export const nutrition = {
  id: 'nutrition', contractVersion: 1, requires: [], optional: ['fitness'],
  pages: [page], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
