import { useEffect, useRef, useState } from 'react';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';

export function PdfOcr({ api, hash, pages, onSaved }: {
  api: KnowledgeDesktopApi; hash: string; pages: number; onSaved: () => void;
}) {
  const [page, setPage] = useState(1);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const job = useRef('');
  useEffect(() => () => {
    if (job.current) void api.cancelPdfPage?.(job.current).catch(() => {});
    job.current = '';
  }, [api, hash]);
  if (!api.previewPdfPage || !api.acceptPdfPage || !api.cancelPdfPage) return null;

  async function preview() {
    const token = crypto.randomUUID();
    job.current = token;
    setRunning(true);
    setStatus('正在本机识别第 ' + page + ' 页…');
    try {
      const result = await api.previewPdfPage!(hash, page, token);
      if (job.current !== result.token) return;
      setText(result.text);
      setStatus('第 ' + result.page + ' 页 · 本地 OCR，核对后再加入检索');
    } catch (error) {
      if (job.current === token) { setStatus(String(error)); job.current = ''; }
    } finally { setRunning(false); }
  }
  async function accept() {
    setSaving(true);
    try {
      await api.acceptPdfPage!(job.current);
      setText('');
      job.current = '';
      setStatus('第 ' + page + ' 页已加入本地检索，请重新核对原引用。');
      onSaved();
    } catch (error) { setStatus(String(error)); }
    finally { setSaving(false); }
  }
  function cancel() {
    const token = job.current;
    job.current = '';
    setText('');
    setStatus('已放弃识别结果，索引未变。');
    void api.cancelPdfPage!(token).catch(() => setStatus('取消请求未送达，未确认的结果不会写入。'));
  }

  return <details>
    <summary>扫描页文字识别（本地 OCR）</summary>
    <p>仅处理无文字层的指定页，不上传页面。采用后将替换该页旧识别结果，旧引用需重新核验。</p>
    <label>页码（共 {pages} 页）<input type="number" min={1} max={pages} value={page}
      disabled={running || !!text} onChange={event => setPage(Number(event.target.value))} /></label>
    <button type="button" disabled={running || !!text || !Number.isInteger(page) || page < 1 || page > pages}
      onClick={() => void preview()}>识别此页</button>
    {status && <p role="status">{status}</p>}
    {text && <><pre style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{text}</pre>
      <button type="button" disabled={saving} onClick={() => void accept()}>确认采用第 {page} 页</button></>}
    {(running || text) && <button type="button" disabled={saving} onClick={cancel}>取消识别</button>}
  </details>;
}
