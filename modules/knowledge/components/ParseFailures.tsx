import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';
import type { ExplorerResult } from '../contracts/explorer/explorer-types';

const advice: Record<string, string> = {
  ENCRYPTED_PDF: '请先解密文件，再重新扫描。',
  RESOURCE_LIMIT: '请先拆分文件，再重新扫描。',
  UNSUPPORTED_FORMAT: '请转换文件格式后重新扫描。',
  SOURCE_CHANGED: '原件已变更，请重新扫描。',
  UNSUPPORTED_ENCODING: '请转为 UTF-8 后重新扫描。',
};

export function ParseFailures({ api, folderId, revision, onRefresh }: {
  api: KnowledgeDesktopApi; folderId: string; revision: number; onRefresh: () => void;
}) {
  const [page, setPage] = useState<ExplorerResult | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => {
    let active = true;
    void api.browseExplorer({ folderId, failedOnly: true, offset, limit: 10 }).then(result => {
      if (!active) return;
      setError('');
      if (offset && offset >= result.total) setOffset(0);
      else setPage(result);
    }).catch(error => { if (active) { setPage(null); setError(String(error)); } });
    return () => { active = false; };
  }, [api, folderId, offset, revision]);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await api.getStatus(pending);
        if (!active) return;
        if (status?.status === 'pending' || status?.status === 'processing') {
          timer = setTimeout(poll, 700);
        } else {
          setPending('');
          onRefresh();
        }
      } catch (error) {
        if (active) { setPending(''); setError(String(error)); }
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [api, pending, onRefresh]);
  const [checking, setChecking] = useState(false);
  async function retry(hash: string) {
    setChecking(true);
    setError('');
    try {
      const status = await api.getStatus(hash);
      if (status?.status !== 'failed' || advice[status.errorCode || '']) { onRefresh(); return; }
      await api.parseFile(hash);
      setPending(hash);
    } catch (error) { setError(String(error)); }
    finally { setChecking(false); }
  }
  return <section aria-label="解析失败清单">
    {error && <div role="alert" className="knowledge-error knowledge-actions">
      <span>{error}</span>
      <Button type="button" size="sm" variant="outline" onClick={onRefresh}>重新读取</Button>
    </div>}
    {pending && <output>正在重新解析…</output>}
    {page?.total === 0 && <p>当前范围没有解析失败的文件。</p>}
    <ul className="knowledge-files">
      {page?.entries.map(entry => <li key={entry.folderId + entry.key}>
        <p className="knowledge-path"><strong>{entry.path}</strong></p>
        <div className="knowledge-actions">
          <span className="knowledge-path">{entry.failure?.reason}</span>
          {advice[entry.failure?.code || ''] || <Button type="button" size="sm" variant="outline"
            disabled={checking || !!pending || !entry.hash}
            onClick={() => void retry(entry.hash!)}>重试解析</Button>}
        </div>
      </li>)}
    </ul>
    <div className="knowledge-actions">
      {offset > 0 && <Button type="button" size="sm" variant="outline" onClick={() => setOffset(offset - 10)}>上一页失败文件</Button>}
      {page && offset + 10 < page.total && <Button type="button" size="sm" variant="outline" onClick={() => setOffset(offset + 10)}>下一页失败文件</Button>}
    </div>
  </section>;
}
