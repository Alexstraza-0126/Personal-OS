import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { watchScanProgress } from './scan-progress';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';

export function useFolderScan(api?: KnowledgeDesktopApi) {
  const [job, setJob] = useState('');
  const [label, setLabel] = useState('');
  const current = useRef('');
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (!job || !api?.scanProgress || cancelling) return;
    return watchScanProgress(() => api.scanProgress!(job), setLabel);
  }, [api, job, cancelling]);

  async function cancel() {
    if (!job || !api?.cancelScan || cancelling) return;
    setCancelling(true);
    try {
      const accepted = await api.cancelScan(job);
      if (current.current === job) setLabel(accepted ? '正在取消扫描' : '扫描已结束');
    } catch {
      if (current.current === job) {
        setCancelling(false);
        setLabel('未能取消，请重试');
      }
    }
  }

  async function scan(id: string, options?: { recognize?: boolean }) {
    if (!api) throw new Error('桌面资料服务不可用');
    if (!api.scanProgress || !api.cancelScan) return api.scanFolder(id, options);
    const scanId = crypto.randomUUID();
    current.current = scanId;
    setCancelling(false);
    setLabel('等待扫描 · 已检查 0 个文件');
    setJob(scanId);
    try { return await api.scanFolder(id, { ...options, scanId }); }
    finally {
      if (current.current === scanId) { current.current = ''; setJob(''); }
    }
  }
  return { scan, controls: job && <div className="knowledge-actions">
    <output>{label}</output>
    <Button type="button" size="sm" variant="outline" disabled={cancelling}
      onClick={() => void cancel()}>取消扫描</Button>
  </div> };
}
