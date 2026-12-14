import { useRef, useState, type CSSProperties } from 'react';
import { useDeveloperDiagnostics } from '@/desktop/dev-diagnostics/use-developer-diagnostics';
import { rendererIdentity } from '@/desktop/dev-diagnostics/renderer-identity';
import type { ServiceDiagnostics } from '@/desktop/dev-diagnostics/types';
import type { RestartState } from '@/desktop/dev-restart/types';

const rowStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '112px minmax(0,1fr)', gap: 10, padding: '3px 0', margin: 0 };
const labels: Record<string, string> = { open: '已连接', closed: '已关闭', not_initialized: '未初始化', paused: '重启期间暂停读取',
  error: '读取异常', ready: '已初始化', unavailable: '不可用', connecting: '等待连接确认', connected: '已连接', disconnected: '已断开',
  idle: '就绪', updating: '更新中', reloading: '页面重载中', checking: '安全检查中', waiting: '等待用户处理',
  closing: '关闭数据库中', restarting: '重启中' };
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '尚无记录';
function Row({ name, value, id }: { name: string; value: string; id: string }) {
  return <div style={rowStyle}><dt style={{ color: 'var(--color-text-secondary)' }}>{name}</dt><dd data-diagnostic={id} style={{ margin: 0, overflowWrap: 'anywhere' }}>{value}</dd></div>;
}
function serviceValue(service: ServiceDiagnostics) {
  return `${labels[service.state]} · 总开关${service.enabled === null ? '未知' : service.enabled ? '开启' : '关闭'}`;
}

export function DeveloperDiagnosticsPanel({ paused, restart, agentAvailable, close }: {
  paused: boolean; restart: RestartState; agentAvailable: boolean; close: () => void;
}) {
  const { snapshot, failed, hmr, refresh } = useDeveloperDiagnostics(paused);
  const database = snapshot?.data.database;
  const [exporting, setExporting] = useState(false), [exportMessage, setExportMessage] = useState('');
  const exportPending = useRef(false);
  const exportSummary = async () => {
    const api = window.qishiDesktop?.devDiagnostics;
    if (paused || exportPending.current || !api?.exportSummary) return;
    exportPending.current = true; setExporting(true); setExportMessage('');
    try {
      const result = await api.exportSummary({ renderer: rendererIdentity, hmr, agentAvailable });
      setExportMessage({ saved: '诊断摘要已保存到你选择的位置。', cancelled: '已取消导出。',
        busy: '正在导出或安全重启中，请稍后重试。', failed: '导出失败，请检查保存位置后重试。' }[result.status]);
    } catch { setExportMessage('导出失败，请稍后重试。'); }
    finally { exportPending.current = false; setExporting(false); }
  };
  if (typeof window === 'undefined' || !window.qishiDesktop?.devDiagnostics) return null;
  return <section className="developer-diagnostics-panel" aria-label="Developer Diagnostics" style={{ position: 'absolute', right: 12,
    width: 'min(440px, calc(100vw - 24px))', maxHeight: 'min(650px, calc(100dvh - 140px))', overflowY: 'auto',
    padding: 16, borderRadius: 10, background: 'var(--color-surface)', border: '1px solid var(--color-border)', boxShadow: 'var(--shadow-card)',
    fontSize: 12, lineHeight: 1.5 }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
      <strong style={{ fontSize: 14 }}>Developer Diagnostics</strong>
      <div style={{ display: 'flex', gap: 8 }}><button disabled={paused} onClick={() => void refresh()}>刷新诊断</button><button aria-label="关闭开发诊断" onClick={close}>关闭</button></div>
    </div>
    <p style={{ margin: '6px 0 12px', color: 'var(--color-text-secondary)' }}>开发工具 · 只读 · 不修复或清理数据</p>
    <button disabled={paused || exporting || !window.qishiDesktop.devDiagnostics.exportSummary} onClick={() => void exportSummary()}>{exporting ? '正在导出…' : '导出诊断摘要'}</button>
    <small style={{ display: 'block', marginTop: 4, color: 'var(--color-text-secondary)' }}>仅在本地保存状态和版本，不含业务内容或用户路径。</small>
    {exportMessage && <output style={{ display: 'block', marginTop: 6 }}>{exportMessage}</output>}
    {paused && <p role="alert">安全重启检查期间暂停读取，以下为最近快照。</p>}
    {failed && <p role="alert">诊断读取失败；已有快照可能不是最新状态。</p>}
    {!snapshot && <p>{paused ? '等待安全检查结束。' : failed ? '请稍后手动刷新诊断。' : '正在读取诊断…'}</p>}
    <dl style={{ margin: 0 }}>
      <dt style={{ margin: '10px 0 4px', fontWeight: 600 }}>Build</dt>
      <Row id="build-mode" name="运行模式" value={snapshot?.build?.mode ?? '等待主进程确认'} />
      <Row id="renderer-version" name="Renderer version" value={rendererIdentity?.version ?? '未知（需重新启动开发环境）'} />
      <Row id="renderer-session" name="Vite 会话" value={rendererIdentity?.sessionId ?? '未知'} />
      <Row id="runtime-version" name="Runtime version" value={snapshot?.build?.runtime.version ?? '未知'} />
      <Row id="runtime-fingerprint" name="启动文件指纹" value={snapshot?.build?.runtime.fingerprint ?? '未完整读取'} />
      <dt style={{ margin: '10px 0 4px', fontWeight: 600 }}>Runtime</dt>
      <Row id="electron" name="Electron" value={snapshot ? `运行中 · ${snapshot.runtime.version} · PID ${snapshot.runtime.pid}` : '等待主进程确认'} />
      <Row id="node-version" name="Node version" value={snapshot?.runtime.nodeVersion ?? '未知'} />
      <Row id="platform" name="Platform" value={snapshot?.runtime.platform ?? '未知'} />
      <Row id="vite" name="Vite 连接" value={labels[hmr.vite]} />
      <Row id="hmr" name="HMR" value={`${labels[hmr.hmr]} · ${hmr.updateCount} 次更新`} />
      <Row id="hmr-updated" name="最近热更新" value={formatTime(hmr.lastUpdatedAt)} />
      {snapshot && <>
        <Row id="supervisor" name="开发启动器" value={snapshot.runtime.supervisorConnected ? '已连接' : '已断开'} />
        <dt style={{ margin: '12px 0 4px', fontWeight: 600 }}>数据</dt>
        <Row id="database-mode" name="数据来源" value={database?.source === 'isolated_workspace' ? '独立开发档案（实际路径已核对）' : database?.source === 'explicit_directory' ? '显式指定目录（非正式版目录）' : '尚未确认（旧主进程请安全重启）'} />
        <Row id="database-path" name="数据库实际路径" value={database?.path ?? '尚未读取连接路径'} />
        <Row id="database-identity" name="数据库身份" value={database?.identity ?? '文件标识不可用'} />
        <Row id="database-schema" name="数据库结构版本" value={database?.schemaVersion ?? '未知'} />
        <small style={{ display: 'block', color: 'var(--color-text-secondary)' }}>身份是文件标识的指纹，不是内容摘要；路径仅在此面板显示，导出时省略。</small>
        <Row id="sqlite" name="SQLite" value={paused ? labels.paused : labels[snapshot.data.sqlite]} />
        <Row id="last-save" name="最近保存确认" value={formatTime(snapshot.data.lastSavedAt)} />
        <Row id="save-status" name="保存状态" value={snapshot.data.lastSaveStatus === 'failed' ? '最近一次保存未确认成功' : snapshot.data.lastSaveStatus === 'confirmed' ? '已确认成功' : '本次进程尚未观察到保存'} />
        <dt style={{ margin: '12px 0 4px', fontWeight: 600 }}>Modules</dt>
        <Row id="agent" name="Planning runtime" value={agentAvailable ? 'Renderer 确定性模块可用' : '模块不可用'} />
        <Row id="memory" name="Memory" value={paused ? labels.paused : serviceValue(snapshot.services.memory)} />
        <Row id="memory-bundle" name="Memory 运行包" value={`${snapshot.services.memory.bundle === 'prepared' ? '文件已准备' : '文件缺失'} · ${snapshot.services.memory.loaded ? '已加载' : '未加载'}`} />
        <Row id="proactive" name="Proactive" value={paused ? labels.paused : serviceValue(snapshot.services.proactive)} />
        <Row id="proactive-bundle" name="Proactive 运行包" value={`${snapshot.services.proactive.bundle === 'prepared' ? '文件已准备' : '文件缺失'} · ${snapshot.services.proactive.loaded ? '已加载' : '未加载'}`} />
        <dt style={{ margin: '12px 0 4px', fontWeight: 600 }}>Restart</dt>
        <Row id="last-restart" name="最近重启" value={formatTime(snapshot.restart.lastRestartAt)} />
        <Row id="restart-reason" name="重启原因" value={snapshot.restart.lastReason ? '用户手动安全重启' : '本次启动器会话尚无重启'} />
      </>}
      <Row id="restart-state" name="当前重启状态" value={labels[restart.phase] ?? restart.phase} />
      {restart.reasons.length > 0 && <Row id="restart-blockers" name="阻塞原因" value={restart.reasons.join(' · ')} />}
    </dl>
    {snapshot && <small style={{ display: 'block', color: 'var(--color-text-secondary)', marginTop: 12 }}>快照：{formatTime(snapshot.capturedAt)}（北京时间）。Renderer 标识当前 Vite 会话，HMR 后不代表源码版本；Runtime 指纹记录本次启动文件。HMR 统计只记录当前页面，保存确认只记录本次进程，重启信息只记录本次启动器会话。诊断不代表 Agent 执行成功。</small>}
  </section>;
}
