import { manifests, rendererModules, standaloneModules } from '../module-registry';
import { bindModuleSlot } from '../renderer-shell/module-slot';
import { validateRegistry } from '../renderer-shell/registry';

const modules = validateRegistry(manifests);
const personalTools = rendererModules.personalTools;
const toolsAvailability = modules.get(personalTools.id) ?? { available: false as const, reason: '模块未注册' };

export const importantDatesNavigation = personalTools.navigation[0];
export const pickerNavigation = personalTools.navigation[1];
export const ImportantDatesSlot = bindModuleSlot(
  personalTools.dashboardCards[0], toolsAvailability,
);
export const MilestoneManager = bindModuleSlot(personalTools.pages[0], toolsAvailability);
export const PickerManager = bindModuleSlot(personalTools.pages[1], toolsAvailability);
export const CharacterPane = bindModuleSlot(
  rendererModules.character.pages[0],
  modules.get(rendererModules.character.id) ?? { available: false, reason: '模块未注册' },
);
export const CalendarWeek = bindModuleSlot(
  rendererModules.calendar.pages[0],
  modules.get(rendererModules.calendar.id) ?? { available: false as const, reason: '模块未注册' },
);
export const TaskBoard = bindModuleSlot(
  rendererModules.tasks.pages[0],
  modules.get(rendererModules.tasks.id) ?? { available: false as const, reason: '模块未注册' },
);
export const KnowledgeSettings = bindModuleSlot(
  rendererModules.knowledge.pages[0],
  modules.get(rendererModules.knowledge.id) ?? { available: false as const, reason: '模块未注册' },
);
export const HealthPanel = bindModuleSlot(rendererModules.fitness.pages[0], modules.get('fitness') ?? { available: false as const, reason: '模块未注册' });
export const NutritionDialog = bindModuleSlot(rendererModules.nutrition.pages[0], modules.get('nutrition') ?? { available: false as const, reason: '模块未注册' });

export const standaloneEntries = standaloneModules.map(module => {
  const status = modules.get(module.id)!;
  const pages = module.pages.map(page => ({
    ...page, route: `module/${page.id}` as const, Slot: bindModuleSlot(page, status),
  }));
  return {
    id: module.id, pages,
    navigation: module.navigation.map(link => {
      const target = pages.find(page => page.id === link.target);
      if (!target) throw new Error(`独立页面导航目标无效：${link.target}`);
      return { ...link, route: target.route };
    }),
    cards: module.dashboardCards.map(card => ({ id: card.id, Slot: bindModuleSlot(card, status) })),
    context: status.available ? module.context : undefined,
  };
});
