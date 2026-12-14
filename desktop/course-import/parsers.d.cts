import type { ImportSource, ImportRow, ImportPage } from '../../lib/course-import/types';
export type SourceTable = {
  rows: unknown[][]; source: ImportSource; confidence: number; text?: string; ocr?: boolean;
  merges?: { s: { r: number; c: number }; e: { r: number; c: number } }[];
};
export type ParserContext = { runtime: string; progress: (message: string) => void };
export interface ParserAdapter {
  id: string;
  extensions: string[];
  parse(buffer: Buffer, source: ImportSource, context: ParserContext): Promise<SourceTable[]>;
}
export const parserAdapters: ParserAdapter[];
export function parseFile(filename: string, options?: { runtime?: string; headers?: Record<string, string> }, progress?: (message: string) => void): Promise<{ rows: ImportRow[]; pages: ImportPage[] }>;
export function decodeCsv(buffer: Buffer): string;
export function csvRows(text: string): string[][];
