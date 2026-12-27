import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ParserFile } from '../../contracts/parser/document-types';

export function recognizePage(workerPath: string | undefined, file: ParserFile, pageNumber: number, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const directory = workerPath ? path.dirname(workerPath) : path.resolve('desktop-dist');
    const worker = new Worker(path.join(directory, 'knowledge-ocr-worker.cjs'), {
      workerData: { file, pageNumber }, resourceLimits: { maxOldGenerationSizeMb: 384 },
    });
    let done = false;
    function finish(error?: string, text?: string) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      void worker.terminate().then(() => {
        if (error || !text?.trim()) reject(new Error(error || '此页未识别到文字'));
        else resolve(text);
      }, reject);
    }
    const cancel = () => finish('已取消本地识别');
    const timer = setTimeout(() => finish('识别超过 90 秒，请尝试更小的页面'), 90000);
    signal.addEventListener('abort', cancel, { once: true });
    worker.once('message', packet => finish(packet.error, packet.text));
    worker.once('error', () => finish('识别进程异常，请检查本地语言数据'));
    worker.once('exit', () => finish('识别进程提前结束'));
  });
}
