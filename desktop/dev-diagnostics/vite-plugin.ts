import type { Plugin } from 'vite';

// Read-only custom handshake confirms the existing HMR WebSocket, including late subscribers.
export function developerDiagnosticsPlugin(): Plugin {
  return { name: 'desktop-developer-diagnostics', apply: 'serve', configureServer(server) {
    server.ws.on('qishi:diagnostics:ping', (packet: unknown, client) => {
      const requestId = (packet as { requestId?: unknown } | null)?.requestId;
      if (typeof requestId === 'string' && requestId.length <= 80) {
        client.send('qishi:diagnostics:pong', { requestId });
      }
    });
  } };
}
