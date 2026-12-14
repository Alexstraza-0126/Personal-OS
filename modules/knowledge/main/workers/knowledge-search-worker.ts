import { parentPort, workerData } from 'node:worker_threads';
import { searchDocumentPages } from '../search/search-engine';
import { KnowledgeSearchError, type KnowledgeSearchQuery } from '../../contracts/search/search-types';

try {
  const { filename, options } = workerData as { filename: string; options: KnowledgeSearchQuery };
  parentPort?.postMessage({ result: searchDocumentPages(filename, options) });
} catch (error) {
  parentPort?.postMessage({ error: error instanceof KnowledgeSearchError ? { code: error.code, message: error.message }
    : { code: 'SEARCH_FAILED', message: '正文检索失败，请重试或重建检索索引' } });
}
