import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { KnowledgeLocation } from '../contracts/knowledge-types';

export type IndexedLocation = KnowledgeLocation & { hash: string };
export interface ScanDirectory { path: string; modifiedAt: string }
export interface FolderScan { files: IndexedLocation[]; directories: ScanDirectory[]; skippedLinks: number; excludedKeys: string[] }

export function pathKey(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export async function resolveKnowledgeFolder(input: string): Promise<string> {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || !path.isAbsolute(input)) {
    throw new Error('请选择有效的绝对目录路径');
  }
  const resolved = await realpath(input);
  if (!(await lstat(resolved)).isDirectory()) throw new Error('资料路径必须是文件夹');
  return resolved;
}

function sameVersion(a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

/** Read only, bounded-memory hashing; reject a file that changed while its digest was read. */
export async function inspectKnowledgeFile(filename: string, sourceFolderId: string, signal?: AbortSignal): Promise<IndexedLocation> {
  const before = await lstat(filename);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error(`文件已变化，请重新扫描：${filename}`);
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const initial = await handle.stat();
    if (!sameVersion(before, initial)) throw new Error(`文件已变化，请重新扫描：${filename}`);
    const digest = createHash('sha256');
    const stream = handle.createReadStream({ highWaterMark: 256 * 1024, autoClose: false, signal });
    for await (const chunk of stream) digest.update(chunk);
    const after = await handle.stat();
    const current = await lstat(filename);
    if (!sameVersion(initial, after) || !sameVersion(after, current) || current.isSymbolicLink()) {
      throw new Error(`文件正在修改，请稍后重新扫描：${filename}`);
    }
    return { path: filename, filename: path.basename(filename), extension: path.extname(filename).slice(1).toLowerCase(),
      size: after.size, hash: digest.digest('hex'), createdAt: after.birthtime.toISOString(),
      modifiedAt: after.mtime.toISOString(), sourceFolderId };
  } finally { await handle.close(); }
}

/** A failure aborts the entire snapshot. The caller must never prune on an incomplete traversal. */
export async function scanKnowledgeFolder(folderPath: string, folderId: string, excludedDirectories: string[] = []): Promise<FolderScan> {
  const root = await resolveKnowledgeFolder(folderPath);
  if (pathKey(root) !== pathKey(folderPath)) throw new Error('资料目录已重定向，请移除索引后重新添加');
  if (!Array.isArray(excludedDirectories) || excludedDirectories.length > 200) throw new Error('每次最多排除 200 个目录');
  const excluded = new Set(excludedDirectories.map(item => {
    if (typeof item !== 'string' || !item.trim() || item.length > 4096 || item.includes(':') || item.includes('\0')) throw new Error('请填写有效的相对目录');
    const parts = item.split(/[\\/]/);
    if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('排除项须为根目录以内的相对子目录');
    return pathKey(path.join(root, ...parts));
  }));
  const rootStat = await lstat(root);
  const directories = [root], files: IndexedLocation[] = [], scannedDirectories: ScanDirectory[] = [];
  let skippedLinks = 0, visited = 0;
  while (directories.length) {
    const directory = directories.pop()!;
    const directoryStat = await lstat(directory);
    scannedDirectories.push({ path: directory, modifiedAt: directoryStat.mtime.toISOString() });
    if (directoryStat.isSymbolicLink() || pathKey(await realpath(directory)) !== pathKey(directory)) {
      throw new Error('扫描中目录发生变化，请重新扫描');
    }
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (++visited > 100000) throw new Error('目录超过 100000 个条目，请选择更小的资料目录');
      if (entry.isSymbolicLink()) { skippedLinks++; continue; }
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!excluded.has(pathKey(filename))) directories.push(filename);
        continue;
      }
      if (!entry.isFile()) continue;
      if (pathKey(await realpath(filename)) !== pathKey(filename)) throw new Error('文件路径已重定向，请重新扫描');
      files.push(await inspectKnowledgeFile(filename, folderId));
    }
    const after = await lstat(directory);
    if (!sameVersion(directoryStat, after)) throw new Error('扫描中目录内容发生变化，请重新扫描');
  }
  const finalRoot = await lstat(root);
  if (rootStat.dev !== finalRoot.dev || rootStat.ino !== finalRoot.ino || finalRoot.isSymbolicLink()) {
    throw new Error('资料目录已变化，请重新扫描');
  }
  return { files, directories: scannedDirectories, skippedLinks, excludedKeys: [...excluded] };
}
