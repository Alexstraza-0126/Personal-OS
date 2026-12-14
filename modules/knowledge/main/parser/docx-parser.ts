import { attribute, children, findElements, officeTitle, paragraphText, readOfficeArchive, xml } from './ooxml-reader';
import type { ParsedDocument } from '../../contracts/parser/document-types';

/** DOCX has paragraphs, not stable printed pages. Page 1 is the logical text document. */
export async function parseDocx(data: Uint8Array, fallbackTitle: string): Promise<ParsedDocument> {
  const archive = readOfficeArchive(data);
  const paragraphs = findElements(xml(archive, 'word/document.xml'), 'p');
  const heading = paragraphs.find(paragraph => {
    const style = findElements(children(paragraph), 'pStyle')[0];
    return style && /^(title|heading1)$/i.test(attribute(style, 'val') || '');
  });
  const title = officeTitle(archive) || (heading ? paragraphText(heading).trim().slice(0, 1000) : '') || fallbackTitle;
  return { title, pages: [{ pageNumber: 1, text: paragraphs.map(paragraphText).join('\n') }], language: null };
}
