import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';
import { DocumentParserError, PARSER_LIMITS } from '../../contracts/parser/document-types';

export type XmlNode = Record<string, unknown>;
export function localName(value: string) { return value.split(':').pop()!; }

/** Only selected XML entries are inflated into memory. Nothing is extracted onto disk. */
export function readOfficeArchive(data: Uint8Array): Record<string, Uint8Array> {
  let expanded = 0;
  const names = new Set<string>();
  try {
    return unzipSync(data, { filter: entry => {
      if (names.has(entry.name) || names.size >= 10000) throw new DocumentParserError('INVALID_DOCUMENT', 'Office 压缩包条目重复或过多');
      names.add(entry.name);
      const selected = /^(docProps\/core\.xml|word\/(document|styles)\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/[^/]+\.xml)$/.test(entry.name);
      if (!selected) return false;
      expanded += entry.originalSize;
      if (entry.originalSize > PARSER_LIMITS.xmlBytes || expanded > PARSER_LIMITS.archiveBytes) {
        throw new DocumentParserError('RESOURCE_LIMIT', 'Office 文档解压文本超过限制');
      }
      return true;
    } });
  } catch (error) {
    if (error instanceof DocumentParserError) throw error;
    throw new DocumentParserError('INVALID_DOCUMENT', '无法读取 Office 文档压缩结构（可能损坏或加密）');
  }
}

export function xml(archive: Record<string, Uint8Array>, name: string, optional = false): XmlNode[] {
  const bytes = archive[name];
  if (!bytes) {
    if (optional) return [];
    throw new DocumentParserError('INVALID_DOCUMENT', `文档缺少必要结构：${name}`);
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source) || SyntaxValidator.validate(source) !== true) {
    throw new DocumentParserError('INVALID_DOCUMENT', 'Office 文档 XML 无效');
  }
  const result: unknown = new XMLParser({ preserveOrder: true, ignoreAttributes: false, trimValues: false,
    parseTagValue: false, parseAttributeValue: false, processEntities: true }).parse(source);
  if (!Array.isArray(result)) throw new DocumentParserError('INVALID_DOCUMENT', 'Office 文档 XML 结构无效');
  return result as XmlNode[];
}
export function elementName(node: XmlNode): string { return Object.keys(node).find(key => key !== ':@') || ''; }
export function children(node: XmlNode): XmlNode[] {
  const value = node[elementName(node)]; return Array.isArray(value) ? value as XmlNode[] : [];
}
export function attributes(node: XmlNode): Record<string, string> { return (node[':@'] || {}) as Record<string, string>; }
export function attribute(node: XmlNode, name: string): string | undefined {
  const attrs = attributes(node);
  return attrs[`@_${name}`] ?? Object.entries(attrs).find(([key]) => key.startsWith('@_') && localName(key.slice(2)) === name)?.[1];
}
export function findElements(nodes: XmlNode[], name: string): XmlNode[] {
  const found: XmlNode[] = [];
  const visit = (items: XmlNode[], depth: number) => {
    if (depth > 128) throw new DocumentParserError('RESOURCE_LIMIT', 'Office 文档 XML 嵌套过深');
    for (const node of items) {
      if (localName(elementName(node)) === name) found.push(node);
      visit(children(node), depth + 1);
    }
  };
  visit(nodes, 0); return found;
}
export function textValue(nodes: XmlNode[]): string {
  return nodes.map(node => typeof node['#text'] === 'string' ? node['#text'] : textValue(children(node))).join('');
}
export function paragraphText(node: XmlNode): string {
  const visit = (items: XmlNode[]): string => items.map(item => {
    const name = localName(elementName(item));
    if (name === 'del' || name === 'instrText' || name === 'delText') return '';
    if (name === 't') return textValue(children(item));
    if (name === 'tab') return '\t';
    if (name === 'br' || name === 'cr') return '\n';
    return visit(children(item));
  }).join('');
  return visit(children(node));
}
export function officeTitle(archive: Record<string, Uint8Array>): string {
  const title = findElements(xml(archive, 'docProps/core.xml', true), 'title')[0];
  return title ? textValue(children(title)).trim().slice(0, 1000) : '';
}
