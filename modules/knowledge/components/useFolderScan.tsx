import { useEffect, useState } from 'react';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';

export function useFolderScan(api?: KnowledgeDesktopApi) {
  const [job, setJob] = useState('');
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (!job || !api?.scanProgress) return;
    let active = true;
    let tick = 0;
    const timer = setInterval(() => {
      const current = ++tick;
      void api.scanProgress!(job).then(progress => {
        if (!active || tick !== current || !progress) return;
        setLabel(progress.phase + ' · 已检查 ' + progress.checked + ' 个文件');
      }).catch(() => {
        if (active) setLabel('暂时无法读取进度，扫描仍在进行');
      });
    }, 400);
    return () => { active = false; clearInterval(timer); };
  }, [api, job]);

  async function scan(id: string, options?: { recognize?: boolean }) {
    if (!api) throw new Error('桌面资料服务不可用');
    if (!api.scanProgress || !api.cancelScan) return api.scanFolder(id, options);
    const scanId = crypto.randomUUID();
    setLabel('等待扫描 · 已检查 0 个文件');
    setJob(scanId);
    try { return await api.scanFolder(id, { ...options, scanId }); }
    finally { setJob(''); }
  }
  return { scan, controls: job && <div>
    <output>{label}</output>
    <button type="button" onClick={() => {
      void api!.cancelScan!(job).then(ok => setLabel(ok ? '正在取消扫描' : '扫描已结束'))
        .catch(() => setLabel('未能取消，请重试'));
    }}>取消扫描</button>
  </div> };
}
