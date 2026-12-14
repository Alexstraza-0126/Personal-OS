'use client';

import { useEffect } from 'react';
import { initializeTheme } from './theme-store';

/** Web mount fallback; Electron restores synchronously in theme-init.ts. */
export function ThemeBootstrap() {
  useEffect(initializeTheme, []);
  return null;
}
