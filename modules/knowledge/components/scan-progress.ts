import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';

export function watchScanProgress(
  read: () => ReturnType<NonNullable<KnowledgeDesktopApi['scanProgress']>>,
  display: (label: string) => void,
) {
  let active = true;
  let timer: ReturnType<typeof setTimeout>;
  async function poll() {
    try {
      const progress = await read();
      if (active && progress) display(progress.phase + ' · 已检查 ' + progress.checked + ' 个文件');
    } catch {
      if (active) display('暂时无法读取进度，扫描仍在进行');
    } finally {
      if (active) timer = setTimeout(poll, 400);
    }
  }
  timer = setTimeout(poll, 400);
  return () => { active = false; clearTimeout(timer); };
}
