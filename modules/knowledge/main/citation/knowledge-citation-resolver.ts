import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import type { CitationStore } from './citation-store';
import type { CitationResolution, CitationValidation, KnowledgeCitation, KnowledgeCitationSource } from '../../contracts/citation/citation-types';
import { verifyCitationSource } from './citation-source';

/** Resolves metadata and a bounded fragment; opening a file belongs to the desktop bridge. */
export class KnowledgeCitationResolver {
  constructor(private readonly store: CitationStore, private readonly getFile: (hash: string) => KnowledgeFile | null,
    private readonly getFolders: () => KnowledgeFolder[]) {}
  private async resolveSource(source: KnowledgeCitationSource): Promise<CitationResolution> {
    const checked = this.store.inspect(source);
    if (!checked.valid) return checked;
    const file = this.getFile(source.fileHash);
    if (!file?.locations.length) return { ...checked, status: 'missing_document', valid: false, reason: '文件没有当前索引位置', fragment: null, pageNumber: null, sourceType: null };
    const current = await verifyCitationSource(file, this.getFolders());
    if (current.status !== 'valid') return { ...checked, ...current, valid: false, fragment: null, pageNumber: null, sourceType: null };
    // Parser completions can run during disk I/O. Never return a previously checked fragment.
    const latest = this.store.inspect(source);
    if (!latest.valid) return latest;
    const indexed = this.getFile(source.fileHash)?.locations.some(location => location.path === current.path);
    if (!indexed) return { ...latest, status: 'missing_document', valid: false, reason: '来源已移出索引', fragment: null, pageNumber: null, sourceType: null };
    return { ...latest, file: { path: current.path, filename: current.filename } };
  }
  async createCitation(source: KnowledgeCitationSource): Promise<KnowledgeCitation> {
    const checked = await this.resolveSource(source);
    if (!checked.valid) throw new Error(`无法创建引用：${checked.reason}`);
    return this.store.create(source);
  }
  async resolveCitation(input: KnowledgeCitation): Promise<CitationResolution> {
    const saved = this.store.canonical(input);
    if (!saved) return { valid: false, status: 'invalid_location', reason: '引用不存在或元数据与已保存记录不符',
      citation: null, file: null, pageNumber: null, fragment: null, sourceType: null };
    return { ...await this.resolveSource(saved), citation: saved };
  }
  async validateCitation(input: KnowledgeCitation): Promise<CitationValidation> {
    const { status, valid, reason } = await this.resolveCitation(input); return { status, valid, reason };
  }
  getCitationSource(input: KnowledgeCitation) { return this.resolveCitation(input); }
}
