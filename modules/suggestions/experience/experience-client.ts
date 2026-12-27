import { validateSuggestionSnapshot } from '../suggestion-validation';
import type { ProactiveDesktopApi, ProactiveResponse } from './experience-types';
async function response(result: Promise<ProactiveResponse>) {
  const value = await result;
  if (!value.ok) throw new Error(value.error.message);
  return { snapshot: validateSuggestionSnapshot(value.snapshot), draft: value.draft, check: value.check };
}
export function createProactiveClient(api: ProactiveDesktopApi) {
  return Object.freeze({
    getSnapshot: () => response(api.getSnapshot()), refresh: (...args: Parameters<ProactiveDesktopApi['refresh']>) => response(api.refresh(...args)),
    checkSuggestions: (...args: Parameters<ProactiveDesktopApi['checkSuggestions']>) => response(api.checkSuggestions(...args)),
    updatePolicy: (...args: Parameters<ProactiveDesktopApi['updatePolicy']>) => response(api.updatePolicy(...args)),
    ignore: (...args: Parameters<ProactiveDesktopApi['ignore']>) => response(api.ignore(...args)),
    snooze: (...args: Parameters<ProactiveDesktopApi['snooze']>) => response(api.snooze(...args)),
    resumePlanning: api.resumePlanning
      ? (...args: Parameters<NonNullable<ProactiveDesktopApi['resumePlanning']>>) => response(api.resumePlanning!(...args))
      : undefined,
    preparePlanning: (...args: Parameters<ProactiveDesktopApi['preparePlanning']>) => response(api.preparePlanning(...args)),
  });
}
