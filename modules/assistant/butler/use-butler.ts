'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { Control, RunView } from './contracts';
import { createButler, type Session } from './coordinator';
import type { ButlerRuntime } from './runtime';

type Options = Pick<Session, 'ports' | 'message'> & {
  config: object;
  available: boolean;
  profile: () => string | undefined;
  blocked: () => boolean;
};

export function useButler(options: Options) {
  const [enabled, setEnabled] = useState(false);
  const [runs, setRuns] = useState<RunView[]>([]);
  const [targetId, setTarget] = useState<string>();
  const [pending, setPending] = useState(0);
  const runtime = useRef<ButlerRuntime | null>(null);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const profile = options.profile();
  const { config, available } = options;
  const [owner, setOwner] = useState({ config, available, profile });
  // Reset the visible state before rendering a new connection or profile.
  if (owner.config !== config || owner.available !== available || owner.profile !== profile) {
    setOwner({ config, available, profile });
    setEnabled(false);
    setTarget(undefined);
    setRuns([]);
    setPending(0);
  }
  useLayoutEffect(() => {
    if (!available) return;
    const session = createButler({
      ports: () => latest.current.ports(),
      current: () => latest.current.profile() === profile && !latest.current.blocked(),
      message: value => latest.current.message(value),
      change: value => {
        setRuns(value);
        setTarget(id => value.some(run => run.runId === id && !['cancelled', 'failed'].includes(run.status)) ? id : undefined);
      },
    });
    runtime.current = session;
    return () => {
      session.dispose();
      runtime.current = null;
    };
  }, [config, available, profile]);

  const leave = () => { setEnabled(false); setTarget(undefined); };
  const send = (text: string) => {
    const session = runtime.current;
    if (!session || options.blocked() || !text.trim() || pending >= 4) return false;
    setPending(count => count + 1);
    setTarget(undefined);
    void session.send(text, targetId).finally(() => {
      if (session === runtime.current) setPending(count => count - 1);
    });
    return true;
  };

  return {
    enabled, send, leave,
    active: pending > 0 || runs.some(run => ['pending', 'running', 'waiting', 'paused'].includes(run.status) || run.hasProposal),
    offerProposal: (...args: Parameters<ButlerRuntime['offerProposal']>) => runtime.current?.offerProposal(...args),
    panel: {
      enabled, runs, targetId, busy: pending > 0,
      onToggle: () => enabled ? leave() : setEnabled(true),
      onTarget: setTarget,
      onControl: (id: string, type: Control) => runtime.current?.control(id, type),
      onClearInvalid: async (id: string) => await runtime.current?.clearInvalidProposals(id) ?? 0,
    },
  };
}
