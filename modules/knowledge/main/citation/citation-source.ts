import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { inspectKnowledgeFile, pathKey } from '../knowledge-indexer';
import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import { PARSER_LIMITS } from '../../contracts/parser/document-types';

export type VerifiedSource = { status: 'valid'; path: string; filename: string }
  | { status: 'invalid_file_changed' | 'missing_document'; reason: string };
/** Full SHA-256 verification of registered locations. All reads are read-only and streamed. */
export async function verifyCitationSource(file: KnowledgeFile, folders: KnowledgeFolder[], options: { maxBytes?: number } = {}): Promise<VerifiedSource> {
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const inspect = async (): Promise<VerifiedSource> => {
    let changed = false;
    for (const location of file.locations.slice(0, 32)) {
      if (controller.signal.aborted) break;
      try {
        const root = folders.find(folder => folder.id === location.sourceFolderId)?.path;
        if (!root) continue;
        const relative = path.relative(root, location.path);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
        const [actualRoot, actualPath, stat] = await Promise.all([realpath(root), realpath(location.path), lstat(location.path)]);
        if (pathKey(actualRoot) !== pathKey(root) || pathKey(actualPath) !== pathKey(location.path) || stat.isSymbolicLink() || !stat.isFile()) continue;
        if (stat.size !== file.size || stat.size > (options.maxBytes ?? PARSER_LIMITS.fileBytes)) { changed = true; continue; }
        const current = await inspectKnowledgeFile(location.path, location.sourceFolderId, controller.signal);
        if (current.hash !== file.hash) { changed = true; continue; }
        // Recheck canonical paths after hashing, including directory redirects during the read.
        if (pathKey(await realpath(root)) !== pathKey(root) || pathKey(await realpath(location.path)) !== pathKey(location.path)) continue;
        return { status: 'valid', path: location.path, filename: location.filename };
      } catch { /* Missing, redirected, unreadable or changing files cannot validate a source. */ }
    }
    return changed ? { status: 'invalid_file_changed', reason: '原文件 SHA-256 或大小已变化' }
      : { status: 'missing_document', reason: '没有可核验的当前来源，请重新扫描或恢复文件' };
  };
  try {
    return await Promise.race([inspect(), new Promise<VerifiedSource>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve({ status: 'missing_document', reason: '来源核验超时，请稍后重试' }); }, 10000);
    })]);
  } finally { clearTimeout(timer); controller.abort(); }
}
