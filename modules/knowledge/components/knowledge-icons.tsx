import {
  Folder,
  FileText,
  FileType,
  Presentation,
  FileCode,
  FileArchive,
  Image,
  File,
  NotebookPen,
  ClipboardList,
  BadgeCheck,
  LibraryBig,
  ListChecks,
  BookOpen,
  GraduationCap,
  Files,
  CircleHelp,
  AlignLeft,
  type LucideIcon,
} from 'lucide-react';
import type { DocumentCategory } from '../contracts/analysis/analysis-types';
export const FILE_ICONS: Record<
  string,
  { icon: LucideIcon; tone: string; label: string }
> = {
  folder: { icon: Folder, tone: 'folder', label: '文件夹' },
  pdf: { icon: FileText, tone: 'pdf', label: 'PDF' },
  ppt: { icon: Presentation, tone: 'slides', label: 'PPT' },
  pptx: { icon: Presentation, tone: 'slides', label: 'PPTX' },
  doc: { icon: FileType, tone: 'word', label: 'DOC' },
  docx: { icon: FileType, tone: 'word', label: 'DOCX' },
  txt: { icon: AlignLeft, tone: 'text', label: 'TXT' },
  md: { icon: FileCode, tone: 'text', label: 'MD' },
  archive: { icon: FileArchive, tone: 'archive', label: '压缩文件' },
  image: { icon: Image, tone: 'image', label: '图片' },
  other: { icon: File, tone: 'other', label: '文件' },
};
export const CATEGORY_ICONS: Record<DocumentCategory, LucideIcon> = {
  course_material: GraduationCap,
  lecture_slide: Presentation,
  note: NotebookPen,
  assignment: ClipboardList,
  solution: BadgeCheck,
  reference: LibraryBig,
  exam: ListChecks,
  textbook: BookOpen,
  other: Files,
  unknown: CircleHelp,
};
export function fileIconKind(extension: string, directory = false) {
  const ext = extension.toLowerCase().replace(/^\./, '');
  return directory
    ? 'folder'
    : /^(zip|rar|7z|tar|gz|bz2|xz)$/.test(ext)
      ? 'archive'
      : /^(png|jpe?g|gif|webp|svg|bmp|tiff?|heic)$/.test(ext)
        ? 'image'
        : FILE_ICONS[ext]
          ? ext
          : 'other';
}
export function KnowledgeFileIcon({
  extension = '',
  directory = false,
}: {
  extension?: string;
  directory?: boolean;
}) {
  const kind = fileIconKind(extension, directory),
    mapping = FILE_ICONS[kind],
    Icon = mapping.icon;
  return (
    <span
      className={`knowledge-format-icon ${mapping.tone}`}
      data-file-kind={kind}
      title={mapping.label}
    >
      <Icon aria-hidden="true" />
    </span>
  );
}
export function KnowledgeCategoryIcon({
  category,
}: {
  category: DocumentCategory;
}) {
  const Icon = CATEGORY_ICONS[category];
  return <Icon aria-hidden="true" className="knowledge-category-icon" />;
}
