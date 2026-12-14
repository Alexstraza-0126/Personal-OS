import type { RendererIdentity } from './types';

// Only the desktop Vite config injects this value; other renderers have no identity.
declare const __QISHI_RENDERER_BUILD__: RendererIdentity | null;
export const rendererIdentity = typeof __QISHI_RENDERER_BUILD__ === 'undefined' ? null : __QISHI_RENDERER_BUILD__;
