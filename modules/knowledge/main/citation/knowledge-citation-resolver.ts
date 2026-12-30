import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import type { SearchLocation } from '../../contracts/search/search-types';
import { pathKey } from '../knowledge-indexer';
import type { CitationStore } from './citation-store';
import type { CitationResolution, CitationValidation, KnowledgeCitation, KnowledgeCitationSource } from '../../contracts/citation/citation-types';
import { verifyCitationSource, type VerifiedSource } from './citation-source';

/** Resolves metadata and a bounded fragment; opening a file belongs to the desktop bridge. */
export class KnowledgeCitationResolver {
  constructor(private readonly store: CitationStore, private readonly getFile: (hash: string) => KnowledgeFile | null,
    private readonly getFolders: () => KnowledgeFolder[]) {}
  async resolveSource(source: KnowledgeCitationSource): Promise<CitationResolution> {
    return (await this.resolveSources([source]))[0];
  }

  async resolveSources(sources: KnowledgeCitationSource[], target?: SearchLocation): Promise<CitationResolution[]> {
    if (!sources.length) return [];
    // Share disk verification only within this batch. Every anchor gets its own fragment check.
    const folders = this.getFolders().filter(folder => folder.enabled && folder.lastScanTime);
    const enabled = new Set(folders.map(folder => folder.id));
    const checks = new Map<string, Promise<VerifiedSource>>();
    const initial = sources.map(source => this.store.inspect(source));
    const files = await Promise.all(sources.map((source, i) => {
      if (!initial[i].valid) return Promise.resolve(null);
      const pending = checks.get(source.fileHash);
      if (pending) return pending;
      const file = this.getFile(source.fileHash);
      if (!file?.locations.length) return Promise.resolve(null);
      // Filter before the bounded location check, even for files duplicated across roots.
      const locations = file.locations.filter(location => enabled.has(location.sourceFolderId)
        && (target === undefined || (location.sourceFolderId === target?.folderId && pathKey(location.path) === target.key)));
      const check = verifyCitationSource({ ...file, locations }, folders);
      checks.set(source.fileHash, check);
      return check;
    }));
    return sources.map<CitationResolution>((source, i) => {
      const checked = initial[i], current = files[i];
      if (!checked.valid) return checked;
      if (!current) return { ...checked, status: 'missing_document', valid: false, reason: '文件没有当前索引位置', fragment: null, pageNumber: null, sourceType: null };
      if (current.status !== 'valid') return { ...checked, ...current, valid: false, fragment: null, pageNumber: null, sourceType: null };
      // Parser completions can run during disk I/O. Never return a previously checked fragment.
      const latest = this.store.inspect(source);
      if (!latest.valid) return latest;
      const indexed = this.getFile(source.fileHash)?.locations.some(location => location.path === current.path
        && (target === undefined || location.sourceFolderId === target.folderId));
      if (!indexed) return { ...latest, status: 'missing_document', valid: false, reason: '来源已移出索引', fragment: null, pageNumber: null, sourceType: null };
      return { ...latest, file: { path: current.path, filename: current.filename } };
    });
  }
  async createCitation(source: KnowledgeCitationSource, target?: SearchLocation): Promise<KnowledgeCitation> {
    const [checked] = await this.resolveSources([source], target);
    if (!checked.valid) throw new Error(`无法创建引用：${checked.reason}`);
    return this.store.create(source);
  }
  async resolveCitation(input: KnowledgeCitation, target?: SearchLocation): Promise<CitationResolution> {
    const saved = this.store.canonical(input);
    if (!saved) return { valid: false, status: 'invalid_location', reason: '引用不存在或元数据与已保存记录不符',
      citation: null, file: null, pageNumber: null, fragment: null, sourceType: null };
    return { ...(await this.resolveSources([saved], target))[0], citation: saved };
  }
  async validateCitation(input: KnowledgeCitation): Promise<CitationValidation> {
    const { status, valid, reason } = await this.resolveCitation(input); return { status, valid, reason };
  }
  getCitationSource(input: KnowledgeCitation) { return this.resolveCitation(input); }
}
