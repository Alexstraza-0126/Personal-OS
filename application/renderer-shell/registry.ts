import type { ModuleManifest } from '../../shared/contracts/renderer-module';

export type ModuleAvailability = Readonly<{ available: true; missingOptional: readonly string[] }>
  | Readonly<{ available: false; reason: string }>;

const supportedContractVersion = 1;

export function validateRegistry(manifests: readonly ModuleManifest[]) {
  const modules = new Map<string, ModuleManifest>();
  const claimedIds = new Set<string>();
  for (const manifest of manifests) {
    if (!manifest.id || modules.has(manifest.id)) throw new Error(`重复或无效的模块 ID：${manifest.id}`);
    modules.set(manifest.id, manifest);
    const targets = [...manifest.pages, ...manifest.dashboardCards];
    for (const entry of [...targets, ...manifest.navigation]) {
      if (!entry.id || claimedIds.has(entry.id)) throw new Error(`重复或无效的入口 ID：${entry.id}`);
      claimedIds.add(entry.id);
    }
    for (const entry of manifest.navigation) {
      if (!targets.some(target => target.id === entry.target)) throw new Error(`找不到导航目标：${entry.target}`);
    }
  }

  const visiting = new Set<string>();
  const statuses = new Map<string, ModuleAvailability>();
  function visit(id: string): ModuleAvailability {
    if (visiting.has(id)) throw new Error(`模块依赖循环：${[...visiting, id].join(' → ')}`);
    const known = statuses.get(id);
    if (known) return known;
    const manifest = modules.get(id);
    if (!manifest) return { available: false, reason: `缺少模块 ${id}` };
    visiting.add(id);
    const missingRequired = manifest.requires.filter(dependency => !visit(dependency).available);
    const missingOptional = manifest.optional.filter(dependency => !visit(dependency).available);
    visiting.delete(id);
    const status: ModuleAvailability = manifest.contractVersion !== supportedContractVersion
      ? { available: false, reason: '模块契约版本不兼容' }
      : missingRequired.length
        ? { available: false, reason: `缺少必需模块：${missingRequired.join('、')}` }
        : { available: true, missingOptional };
    statuses.set(id, status);
    return status;
  }
  for (const id of modules.keys()) visit(id);
  return statuses;
}
