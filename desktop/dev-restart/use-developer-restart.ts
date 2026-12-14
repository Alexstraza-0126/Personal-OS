import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { checkRendererReadiness } from './renderer-readiness';
import type { RendererRestartSnapshot, RestartState } from './types';

const idle: RestartState = { phase: 'idle', requestId: null, status: 'waiting', reasons: [] };

export function useDeveloperRestart(read: () => RendererRestartSnapshot) {
  const api = typeof window === 'undefined' ? undefined : window.qishiDesktop?.devRestart;
  const reader = useRef(read), frozen = useRef(false), attempt = useRef<string | null>(null);
  const [state, setState] = useState(idle), [locked, setLocked] = useState(false);
  useLayoutEffect(() => { reader.current = read; });
  const freeze = useCallback((value: boolean) => { frozen.current = value; setLocked(value); }, []);
  useEffect(() => {
    if (!api) return;
    let mounted = true, stateEventSeen = false;
    const accept = (value: RestartState) => {
      if (!mounted) return;
      attempt.current = ['checking', 'ready', 'closing', 'restarting'].includes(value.phase) ? value.requestId : null;
      freeze(attempt.current !== null); setState(value);
    };
    const removeState = api.onState(value => { stateEventSeen = true; accept(value); });
    const removeCheck = api.onCheck(probe => {
      attempt.current = probe.requestId; freeze(true);
      void checkRendererReadiness(probe, {
        read: () => {
          const snapshot = reader.current();
          return { ...snapshot, editorOpen: snapshot.editorOpen ||
            [...document.querySelectorAll('main.app-shell form')].some(form => form.getClientRects().length > 0) };
        },
        settleEffects: () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))),
        preserveDraft: text => {
          localStorage.setItem('qishi-chat-draft', text);
          if (localStorage.getItem('qishi-chat-draft') !== text) throw new Error('Draft save failed');
        },
        active: () => mounted && attempt.current === probe.requestId,
      }).then(report => {
        if (mounted && attempt.current === probe.requestId) return api.respond(report);
      }).catch(() => {
        if (mounted && attempt.current === probe.requestId) {
          freeze(false); setState({ ...idle, phase: 'waiting', reasons: ['renderer_unavailable'] });
          void api.cancel().catch(() => {});
        }
      });
    });
    // Portals are outside <main inert>; capture also protects those editors during a handshake.
    const preventInput = (event: Event) => {
      if (frozen.current && !(event.target instanceof Element && event.target.closest('[data-dev-restart-control]'))) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    const events = ['pointerdown', 'click', 'keydown', 'beforeinput', 'input', 'change', 'drop', 'submit'];
    events.forEach(name => document.addEventListener(name, preventInput, true));
    void api.getState().then(value => { if (!stateEventSeen) accept(value); }).catch(() => {});
    return () => {
      mounted = false; removeState(); removeCheck();
      events.forEach(name => document.removeEventListener(name, preventInput, true));
      if (attempt.current) void api.respond({ requestId: attempt.current, status: 'waiting', reasons: ['renderer_unavailable'] }).catch(() => {});
      attempt.current = null; frozen.current = false;
    };
  }, [api, freeze]);
  const request = async (preserveChatDraft = false) => {
    if (!api || frozen.current) return;
    freeze(true);
    try { await api.request({ preserveChatDraft }); }
    catch { freeze(false); setState({ ...idle, phase: 'waiting', reasons: ['supervisor_unavailable'] }); }
  };
  const cancel = async () => { if (api) await api.cancel(); };
  return { enabled: Boolean(api), state, locked, request, cancel };
}
