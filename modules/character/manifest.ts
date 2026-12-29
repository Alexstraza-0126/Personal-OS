import type { ModuleManifest, RendererContribution } from '../../shared/contracts/renderer-module';
import type { CharacterPaneProps } from './renderer';

const assistantPane = {
  id: 'character.assistant-pane',
  title: 'persona 角色',
  load: async () => ({ default: (await import('./renderer')).CharacterPane }),
} satisfies RendererContribution<CharacterPaneProps>;

export const character = {
  id: 'character',
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [assistantPane],
  navigation: [],
  dashboardCards: [],
} as const satisfies ModuleManifest;
