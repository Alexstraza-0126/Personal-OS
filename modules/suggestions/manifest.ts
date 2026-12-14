import type { ComponentProps } from 'react';
import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { SuggestionCenter } from './renderer';

const view = {
  id: 'suggestions.view', title: '主动建议',
  load: async () => ({ default: (await import('./renderer')).SuggestionCenter }),
} satisfies RendererContribution<ComponentProps<typeof SuggestionCenter>>;

export const suggestions = {
  id: 'suggestions', contractVersion: 1, requires: [], optional: [],
  pages: [view], navigation: [], dashboardCards: [],
} as const satisfies ModuleManifest;
