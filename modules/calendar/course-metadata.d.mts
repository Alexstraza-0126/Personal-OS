export type CourseMetadataRecord = { id: string; name: string; teacher: string; code?: string };
export type CourseMetadataRules = { nameFind: string; nameReplace: string; teacherFind: string; teacherReplace: string };
export type CourseMetadataChange = { id: string; before: { name: string; teacher: string }; after: { name: string; teacher: string } };
export type CourseMetadataPreview = { expectedRevision: number; changes: CourseMetadataChange[] };
export type CourseMetadataResult<T> = { ok: true; value: T } | { ok: false; error: string };
export class CourseMetadataError extends Error {}
export function buildCourseMetadataPreview(courses: readonly CourseMetadataRecord[], rules: CourseMetadataRules): CourseMetadataChange[];
export function applyCourseMetadataChanges<T extends CourseMetadataRecord>(courses: T[], changes: CourseMetadataChange[]): T[];
export function assertStableCourseBindings(previous: CourseMetadataRecord[], next: CourseMetadataRecord[], state: { tasks?: { id?: string; courseKey?: string }[]; materialCollections?: { id?: string; courseKey?: string }[] }): void;
