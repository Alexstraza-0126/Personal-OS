/** Isolated client display preferences for the Character module. Zero DB, IPC or React dependencies. */
export const CHARACTER_DISPLAY_STORAGE_KEY = 'personal-os.character-display.v1' as const;
export const REDUCED_MOTION_MEDIA_QUERY = '(prefers-reduced-motion: reduce)' as const;

export const REDUCED_MOTION_MODES = ['system', 'reduce', 'full'] as const;
export type ReducedMotionMode = (typeof REDUCED_MOTION_MODES)[number];

export type CharacterDisplayPreferences = Readonly<{
  ambientEnabled: boolean;
  reducedMotionMode: ReducedMotionMode;
  showStatusCaption: boolean;
}>;

export const DEFAULT_CHARACTER_DISPLAY_PREFERENCES: CharacterDisplayPreferences = Object.freeze({
  ambientEnabled: true,
  reducedMotionMode: 'system',
  showStatusCaption: true,
});

export type CharacterDisplayStorage = Readonly<{
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}>;

export type CharacterDisplayStorageEvent = Readonly<{
  key: string | null;
  newValue?: string | null;
  storageArea?: unknown;
}>;

export type CharacterDisplayEventTarget = Readonly<{
  addEventListener: (type: 'storage', listener: (event: CharacterDisplayStorageEvent) => void) => void;
  removeEventListener: (type: 'storage', listener: (event: CharacterDisplayStorageEvent) => void) => void;
}>;

export type ReducedMotionMediaQueryList = Readonly<{
  matches: boolean;
  addEventListener?: (type: 'change', listener: (event: { matches?: boolean }) => void) => void;
  removeEventListener?: (type: 'change', listener: (event: { matches?: boolean }) => void) => void;
  addListener?: (listener: (event: { matches?: boolean }) => void) => void;
  removeListener?: (listener: (event: { matches?: boolean }) => void) => void;
}>;

export type ReducedMotionWindow = Readonly<{
  matchMedia?: (query: string) => ReducedMotionMediaQueryList | null | undefined;
}>;

export type CharacterDisplayWriteResult = Readonly<{
  preferences: CharacterDisplayPreferences;
  persisted: boolean;
}>;

export type CharacterDisplayPreferencesStore = Readonly<{
  getSnapshot: () => CharacterDisplayPreferences;
  subscribe: (listener: (preferences: CharacterDisplayPreferences) => void) => () => void;
  update: (
    patch:
      | Partial<CharacterDisplayPreferences>
      | ((current: CharacterDisplayPreferences) => Partial<CharacterDisplayPreferences>),
  ) => CharacterDisplayPreferences;
  reset: () => CharacterDisplayPreferences;
  syncFromStorage: () => CharacterDisplayPreferences;
  isMemoryFallback: () => boolean;
}>;

export function isReducedMotionMode(value: unknown): value is ReducedMotionMode {
  return value === 'system' || value === 'reduce' || value === 'full';
}

export function nextReducedMotionMode(mode: ReducedMotionMode): ReducedMotionMode {
  if (mode === 'system') return 'reduce';
  if (mode === 'reduce') return 'full';
  return 'system';
}

export function resolveReducedMotion(mode: ReducedMotionMode, systemPrefersReduced: boolean): boolean {
  if (mode === 'reduce') return true;
  if (mode === 'full') return false;
  return Boolean(systemPrefersReduced);
}

function samePreferences(left: CharacterDisplayPreferences, right: CharacterDisplayPreferences): boolean {
  return (
    left.ambientEnabled === right.ambientEnabled
    && left.reducedMotionMode === right.reducedMotionMode
    && left.showStatusCaption === right.showStatusCaption
  );
}

export function sanitizeCharacterDisplayPreferences(value: unknown): CharacterDisplayPreferences {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
  }
  const record = value as Record<string, unknown>;
  const ambientEnabled =
    Object.hasOwn(record, 'ambientEnabled') && typeof record.ambientEnabled === 'boolean'
      ? record.ambientEnabled
      : DEFAULT_CHARACTER_DISPLAY_PREFERENCES.ambientEnabled;
  const reducedMotionMode =
    Object.hasOwn(record, 'reducedMotionMode') && isReducedMotionMode(record.reducedMotionMode)
      ? record.reducedMotionMode
      : DEFAULT_CHARACTER_DISPLAY_PREFERENCES.reducedMotionMode;
  const showStatusCaption =
    Object.hasOwn(record, 'showStatusCaption') && typeof record.showStatusCaption === 'boolean'
      ? record.showStatusCaption
      : DEFAULT_CHARACTER_DISPLAY_PREFERENCES.showStatusCaption;
  const normalized: CharacterDisplayPreferences = Object.freeze({
    ambientEnabled,
    reducedMotionMode,
    showStatusCaption,
  });
  return samePreferences(normalized, DEFAULT_CHARACTER_DISPLAY_PREFERENCES)
    ? DEFAULT_CHARACTER_DISPLAY_PREFERENCES
    : normalized;
}

export function parseCharacterDisplayPreferences(raw: string | null | undefined): CharacterDisplayPreferences {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
  try {
    return sanitizeCharacterDisplayPreferences(JSON.parse(raw) as unknown);
  } catch {
    return DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
  }
}

function getBrowserStorage(): CharacterDisplayStorage | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const candidate = (globalThis as { localStorage?: unknown }).localStorage;
    if (!candidate || typeof candidate !== 'object') return null;
    const storage = candidate as Partial<CharacterDisplayStorage>;
    return typeof storage.getItem === 'function' && typeof storage.setItem === 'function'
      ? (storage as CharacterDisplayStorage)
      : null;
  } catch {
    return null;
  }
}

function getBrowserEventTarget(): CharacterDisplayEventTarget | null {
  try {
    if (typeof window === 'undefined') return null;
    if (typeof window.addEventListener !== 'function' || typeof window.removeEventListener !== 'function') {
      return null;
    }
    return window as unknown as CharacterDisplayEventTarget;
  } catch {
    return null;
  }
}

function safeGetItem(storage: CharacterDisplayStorage | null, key: string): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return typeof raw === 'string' ? raw : null;
  } catch {
    return null;
  }
}

export function readCharacterDisplayPreferences(
  storage?: CharacterDisplayStorage | null,
  key: string = CHARACTER_DISPLAY_STORAGE_KEY,
): CharacterDisplayPreferences {
  const active = storage === undefined ? getBrowserStorage() : storage;
  if (!active) return DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
  return parseCharacterDisplayPreferences(safeGetItem(active, key));
}

export function writeCharacterDisplayPreferences(
  preferences: CharacterDisplayPreferences,
  storage?: CharacterDisplayStorage | null,
  key: string = CHARACTER_DISPLAY_STORAGE_KEY,
): CharacterDisplayWriteResult {
  const sanitized = sanitizeCharacterDisplayPreferences(preferences);
  const active = storage === undefined ? getBrowserStorage() : storage;
  if (!active) return Object.freeze({ preferences: sanitized, persisted: false });
  try {
    active.setItem(key, JSON.stringify(sanitized));
    return Object.freeze({ preferences: sanitized, persisted: true });
  } catch {
    return Object.freeze({ preferences: sanitized, persisted: false });
  }
}

export function bindCharacterDisplayStorageSync(
  onChange: (preferences: CharacterDisplayPreferences) => void,
  target?: CharacterDisplayEventTarget | null,
  options: Readonly<{ storage?: CharacterDisplayStorage | null; key?: string }> = {},
): () => void {
  const activeTarget = target === undefined ? getBrowserEventTarget() : target;
  if (!activeTarget) return () => {};
  const key = options.key ?? CHARACTER_DISPLAY_STORAGE_KEY;
  const listener = (event: CharacterDisplayStorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    const expectedStorage = options.storage === undefined ? getBrowserStorage() : options.storage;
    if (expectedStorage && event.storageArea != null && event.storageArea !== expectedStorage) return;
    if (event.key === null) {
      onChange(DEFAULT_CHARACTER_DISPLAY_PREFERENCES);
      return;
    }
    const raw = event.newValue === undefined ? safeGetItem(expectedStorage, key) : event.newValue;
    onChange(parseCharacterDisplayPreferences(raw));
  };
  try {
    activeTarget.addEventListener('storage', listener);
  } catch {
    return () => {};
  }
  return () => {
    try {
      activeTarget.removeEventListener('storage', listener);
    } catch {
      /* Ignore target teardown failures. */
    }
  };
}

export function createCharacterDisplayPreferencesStore(
  options: Readonly<{
    storage?: CharacterDisplayStorage | null;
    key?: string;
    target?: CharacterDisplayEventTarget | null;
  }> = {},
): CharacterDisplayPreferencesStore {
  const key = options.key ?? CHARACTER_DISPLAY_STORAGE_KEY;
  const resolveStorage = () => (options.storage === undefined ? getBrowserStorage() : options.storage);
  const resolveTarget = () => (options.target === undefined ? getBrowserEventTarget() : options.target);

  let initialized = false;
  let initializedStorage: CharacterDisplayStorage | null = null;
  let hasLocalUpdates = false;
  let memoryFallback = false;
  let current: CharacterDisplayPreferences = DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
  const listeners = new Set<(preferences: CharacterDisplayPreferences) => void>();
  let detachSync: (() => void) | null = null;

  const notify = (next: CharacterDisplayPreferences) => {
    for (const listener of Array.from(listeners)) {
      if (listeners.has(listener)) listener(next);
    }
  };

  const apply = (next: CharacterDisplayPreferences) => {
    if (samePreferences(current, next)) return current;
    current = next;
    notify(current);
    return current;
  };

  const ensureInitialized = () => {
    const active = resolveStorage();
    if (!initialized || (options.storage === undefined && active !== initializedStorage && !hasLocalUpdates)) {
      initialized = true;
      initializedStorage = active;
      if (!active) {
        memoryFallback = true;
        current = DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
        return;
      }
      memoryFallback = false;
      current = parseCharacterDisplayPreferences(safeGetItem(active, key));
    }
  };

  const getSnapshot = (): CharacterDisplayPreferences => {
    ensureInitialized();
    return current;
  };

  const update = (
    patch:
      | Partial<CharacterDisplayPreferences>
      | ((preferences: CharacterDisplayPreferences) => Partial<CharacterDisplayPreferences>),
  ): CharacterDisplayPreferences => {
    const base = getSnapshot();
    const partial = typeof patch === 'function' ? patch(base) : patch;
    const candidate = sanitizeCharacterDisplayPreferences({ ...base, ...partial });
    const active = resolveStorage();
    const result = writeCharacterDisplayPreferences(candidate, active, key);
    hasLocalUpdates = true;
    initializedStorage = active;
    memoryFallback = !result.persisted;
    return apply(result.preferences);
  };

  const reset = (): CharacterDisplayPreferences => update(DEFAULT_CHARACTER_DISPLAY_PREFERENCES);

  const syncFromStorage = (): CharacterDisplayPreferences => {
    const active = resolveStorage();
    initialized = true;
    initializedStorage = active;
    if (!active) {
      memoryFallback = true;
      return current;
    }
    memoryFallback = false;
    return apply(parseCharacterDisplayPreferences(safeGetItem(active, key)));
  };

  const subscribe = (listener: (preferences: CharacterDisplayPreferences) => void): (() => void) => {
    listeners.add(listener);
    if (listeners.size === 1 && !detachSync) {
      detachSync = bindCharacterDisplayStorageSync(
        (next) => {
          initialized = true;
          initializedStorage = resolveStorage();
          memoryFallback = false;
          apply(next);
        },
        resolveTarget(),
        { storage: options.storage, key },
      );
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && detachSync) {
        detachSync();
        detachSync = null;
      }
    };
  };

  return Object.freeze({
    getSnapshot,
    subscribe,
    update,
    reset,
    syncFromStorage,
    isMemoryFallback: () => memoryFallback,
  });
}

export const characterDisplayPreferencesStore: CharacterDisplayPreferencesStore =
  createCharacterDisplayPreferencesStore();

function getBrowserMediaWindow(): ReducedMotionWindow | null {
  try {
    if (typeof window === 'undefined') return null;
    return window as unknown as ReducedMotionWindow;
  } catch {
    return null;
  }
}

export function readSystemReducedMotion(target?: ReducedMotionWindow | null): boolean {
  const active = target === undefined ? getBrowserMediaWindow() : target;
  if (!active || typeof active.matchMedia !== 'function') return false;
  try {
    return Boolean(active.matchMedia(REDUCED_MOTION_MEDIA_QUERY)?.matches);
  } catch {
    return false;
  }
}

export function subscribeSystemReducedMotion(
  onChange: (prefersReduced: boolean) => void,
  target?: ReducedMotionWindow | null,
): () => void {
  const active = target === undefined ? getBrowserMediaWindow() : target;
  if (!active || typeof active.matchMedia !== 'function') return () => {};
  let query: ReducedMotionMediaQueryList | null | undefined;
  try {
    query = active.matchMedia(REDUCED_MOTION_MEDIA_QUERY);
  } catch {
    return () => {};
  }
  if (!query) return () => {};
  const listener = (event?: { matches?: boolean }) => {
    onChange(typeof event?.matches === 'boolean' ? event.matches : Boolean(query?.matches));
  };
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', listener);
    return () => {
      query?.removeEventListener?.('change', listener);
    };
  }
  if (typeof query.addListener === 'function') {
    query.addListener(listener);
    return () => {
      query?.removeListener?.(listener);
    };
  }
  return () => {};
}
