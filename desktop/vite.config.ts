import path from 'node:path';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/postcss';
import react from '@vitejs/plugin-react';
import { build, defineConfig, type Plugin } from 'vite';
import { developerDiagnosticsPlugin } from './dev-diagnostics/vite-plugin';
import { buildKnowledgeRuntime } from './knowledge-build.mjs';
import { buildCourseImport } from './course-import-build.mjs';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url));
const projectRoot = path.resolve(desktopRoot, '..');

// Package the same TS Core for Electron without shipping a compiler or a second implementation.
function memoryRuntime(): Plugin {
  let outputDirectory: string;
  return {
    name: 'memory-service-runtime',
    apply: 'build',
    configResolved(config) { outputDirectory = path.resolve(config.root, config.build.outDir); },
    async closeBundle() {
      await build({
        configFile: false,
        logLevel: 'warn',
        build: {
          outDir: outputDirectory,
          emptyOutDir: false,
          minify: false,
          target: 'node22',
          lib: { entry: path.join(desktopRoot, 'memory-runtime.ts'), formats: ['cjs'], fileName: () => 'memory-core.cjs' },
        },
      });
      await build({
        configFile: false, logLevel: 'warn',
        build: { outDir: outputDirectory, emptyOutDir: false, minify: false, target: 'node22',
          lib: { entry: path.join(desktopRoot, 'proactive-runtime.ts'), formats: ['cjs'], fileName: () => 'proactive-core.cjs' } },
      });
      await build({ configFile: false, logLevel: 'warn',
        build: { outDir: outputDirectory, emptyOutDir: false, minify: false, target: 'node22',
          lib: { entry: path.join(desktopRoot, 'personal-tools-runtime.ts'), formats: ['cjs'], fileName: () => 'personal-tools-core.cjs' } },
      });
      await buildKnowledgeRuntime(outputDirectory);
      await buildCourseImport(outputDirectory);
    },
  };
}

// Development alone permits Vite's loopback connection and nonce-authorized Refresh preamble.
function developerSecurity(nonce: string, port: number): Plugin {
  return {
    name: 'desktop-developer-security',
    apply: 'serve',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace("script-src 'self';", `script-src 'self' 'nonce-${nonce}';`)
          .replace("connect-src 'none'", `connect-src 'self' ws://localhost:${port}`);
      },
    },
  };
}

export default defineConfig(({ command }) => {
  const developer = command === 'serve';
  const port = developer ? Number(process.env.QISHI_DESKTOP_DEV_PORT || 5173) : 5173;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('QISHI_DESKTOP_DEV_PORT 必须是 1024–65535 的整数');
  const nonce = developer ? randomBytes(18).toString('base64') : '';
  return {
    root: desktopRoot,
    base: './',
    define: { __QISHI_RENDERER_BUILD__: JSON.stringify(developer ? {
      mode: 'dev', version: JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version,
      sessionId: randomBytes(8).toString('hex'), startedAt: new Date().toISOString(),
    } : null) },
    css: { postcss: { plugins: [tailwindcss()] } },
    plugins: [react(), memoryRuntime(), ...(developer ? [developerSecurity(nonce, port), developerDiagnosticsPlugin()] : [])],
    html: developer ? { cspNonce: nonce } : undefined,
    server: developer ? {
      host: 'localhost', port, strictPort: true,
      hmr: { host: 'localhost', port }, fs: { allow: [projectRoot] },
    } : undefined,
    resolve: { alias: { '@': projectRoot } },
    build: {
      outDir: path.join(projectRoot, 'desktop-dist'),
      emptyOutDir: true,
    },
  };
});
