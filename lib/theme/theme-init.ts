import { initializeTheme } from './theme-store';

// Imported before createRoot in Electron: restore before the first rendered frame, under its CSP.
initializeTheme();
