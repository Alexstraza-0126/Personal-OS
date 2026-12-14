import path from 'node:path';
import { attribute, attributes, findElements, officeTitle, paragraphText, readOfficeArchive, xml } from './ooxml-reader';
import { DocumentParserError, PARSER_LIMITS, type ParsedDocument } from '../../contracts/parser/document-types';

/** Slide numbers follow the presentation relationship order, not slide filenames. */
export async function parsePptx(data: Uint8Array, fallbackTitle: string): Promise<ParsedDocument> {
  const archive = readOfficeArchive(data);
  const slides = findElements(xml(archive, 'ppt/presentation.xml'), 'sldId');
  const relationships = findElements(xml(archive, 'ppt/_rels/presentation.xml.rels'), 'Relationship');
  if (!slides.length || slides.length > PARSER_LIMITS.pages) throw new DocumentParserError('RESOURCE_LIMIT', '幻灯片数量无效或超过 2000 张');
  const pages = slides.map((slide, index) => {
    const attrs = attributes(slide);
    const reference = attrs['@_r:id'] ?? Object.entries(attrs).find(([key]) => key.startsWith('@_') && key.includes(':') && key.endsWith(':id'))?.[1];
    const relationship = relationships.find(item => attribute(item, 'Id') === reference);
    if (!relationship || attribute(relationship, 'TargetMode') === 'External') throw new DocumentParserError('INVALID_DOCUMENT', '幻灯片关系无效');
    const target = attribute(relationship, 'Target') || '';
    const filename = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join('ppt', target));
    if (!/^ppt\/slides\/[^/]+\.xml$/.test(filename)) throw new DocumentParserError('INVALID_DOCUMENT', '幻灯片路径无效');
    const tree = xml(archive, filename);
    return { pageNumber: index + 1, text: findElements(tree, 'p').map(paragraphText).join('\n') };
  });
  return { title: officeTitle(archive) || fallbackTitle, pages, language: null };
}
