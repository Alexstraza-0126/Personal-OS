'use client';

import { useSyncExternalStore } from 'react';
import { isThemeId, themes, themeConfig, THEME_STORAGE_KEY, type ThemeId } from './themes';

const listeners = new Set<() => void>();
let currentTheme: ThemeId = themeConfig.defaultTheme;
let initialized = false;
let storageAvailable = true;

function notify() {
  listeners.forEach((listener) => listener());
}

function applyTheme(id: ThemeId) {
  currentTheme = id;
  const root = document.documentElement;
  root.dataset.theme = id;
  root.classList.toggle('dark', themes.find((theme) => theme.id === id)?.mode === 'dark');
  // Also applies to portalled dialogs and native controls; never touches domain state or IPC.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
    getComputedStyle(root).getPropertyValue('--color-bg').trim());
}

export function initializeTheme() {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;
  let id = themeConfig.defaultTheme;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(saved)) id = saved;
  } catch {
    storageAvailable = false;
  }
  applyTheme(id);
  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    applyTheme(isThemeId(event.newValue) ? event.newValue : themeConfig.defaultTheme);
    notify();
  });
}

/** Public UI API: setTheme('lavender-night'). Invalid input is ignored at runtime too. */
export function setTheme(id: ThemeId) {
  if (typeof window === 'undefined' || !isThemeId(id)) return;
  initializeTheme();
  applyTheme(id);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, id);
    storageAvailable = true;
  } catch {
    storageAvailable = false;
  }
  notify();
}

function subscribe(listener: () => void) {
  initializeTheme();
  listeners.add(listener);
  // A web SSR render starts with the default snapshot and reconciles saved choice on mount.
  listener();
  return () => { listeners.delete(listener); };
}

export function useTheme() {
  const themeId = useSyncExternalStore(subscribe, () => currentTheme, () => themeConfig.defaultTheme);
  const persistent = useSyncExternalStore(subscribe, () => storageAvailable, () => true);
  return { themeId, setTheme, persistent };
}
