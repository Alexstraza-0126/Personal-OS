import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToolsCommand, ToolsError, ToolsPort, ToolsRequest, ToolsResult, ToolsSnapshot } from './contracts';
import { keysForCommand, PersonalToolsError, readToolsValues } from './service';

export function makeToolRequest(command: ToolsCommand, basis: ToolsSnapshot): ToolsRequest {
  return {
    commandId: crypto.randomUUID(), generation: basis.generation,
    revisions: Object.fromEntries(keysForCommand(command).map(key => [key, basis.revisions[key]])),
    command,
  };
}

export function requireToolResult(result: ToolsResult) {
  if (!result.ok) throw new PersonalToolsError(result.error.code, result.error.message);
  return result.snapshot;
}

export function useToolsModel(port: ToolsPort | null) {
  const [entry, setEntry] = useState<{ port: ToolsPort; snapshot: ToolsSnapshot } | null>(null);
  const latest = useRef<typeof entry>(null);
  const cancel = useRef<AbortController | null>(null);
  const accept = useCallback((source: ToolsPort, next: ToolsSnapshot) => {
    const old = latest.current;
    if (old?.port === source && next.generation === old.snapshot.generation && next.seq < old.snapshot.seq) return;
    const result = { port: source, snapshot: next };
    latest.current = result;
    setEntry(result);
  }, []);

  const refresh = useCallback(async () => {
    if (!port) throw new PersonalToolsError('OWNER_CHANGED', '工具数据尚未加载');
    const active = cancel.current;
    const next = await port.read();
    if (active && !active.signal.aborted) accept(port, next);
    return next;
  }, [accept, port]);

  useEffect(() => {
    if (!port) return;
    const lifetime = new AbortController();
    cancel.current = lifetime;
    const update = () => { void refresh().catch(() => { /* An explicit retry can recover a read failure. */ }); };
    // Subscribe first. A commit that races the first read triggers another snapshot;
    // numbered snapshots prevent an older response overwriting a newer one.
    const remove = port.subscribe?.(update);
    window.addEventListener('focus', update);
    update();
    return () => { lifetime.abort(); remove?.(); window.removeEventListener('focus', update); };
  }, [port, refresh]);

  const send = useCallback(async (command: ToolsCommand, basis?: ToolsSnapshot) => {
    if (!port) throw new PersonalToolsError('OWNER_CHANGED', '工具数据尚未加载');
    const current = basis ?? (latest.current?.port === port ? latest.current.snapshot : await refresh());
    const active = cancel.current;
    const request = makeToolRequest(command, current);
    let result;
    try { result = await port.execute(request); }
    catch {
      await refresh().catch(() => {});
      throw new PersonalToolsError('OUTCOME_UNKNOWN', '无法确认保存结果。已尝试重新读取，请先核对，避免重复提交');
    }
    if (!result.ok && result.error.retryAction !== 'edit') await refresh().catch(() => {});
    const next = requireToolResult(result);
    if (active && !active.signal.aborted) accept(port, next);
    return next;
  }, [accept, port, refresh]);

  const snapshot = entry?.port === port ? entry.snapshot : null;
  return {
    values: snapshot?.values ?? readToolsValues({}), ready: Boolean(snapshot),
    send, snapshot, refresh,
  };
}

export function errorCode(error: unknown): ToolsError['code'] | undefined {
  return error instanceof PersonalToolsError ? error.code : undefined;
}
