import type { Course } from './contracts';
import type { queryCalendar } from './read';
import { interval } from './domain.mjs';

function text(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/[,;]/g, '\\$&');
}

function timestamp(time: number) {
  return new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// A continuation starts with a space, which counts toward the 75-octet limit.
function fold(line: string) {
  const encoder = new TextEncoder();
  let result = '', bytes = 0;
  for (const char of line) {
    const length = encoder.encode(char).byteLength;
    if (bytes + length > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    bytes += length;
    result += char;
  }
  return result;
}

export function weekIcs(calendar: ReturnType<typeof queryCalendar>, courses: readonly Course[], now = Date.now()) {
  const rooms = new Map(courses.map(course => [course.id, course.location]));
  const rows = [
    ...calendar.courses.filter(course => !course.absent).map(course => ({
      entry: course, uid: 'class-' + course.id, location: rooms.get(course.courseId),
    })),
    ...calendar.events.map(event => ({ entry: event, uid: 'event-' + event.id, location: undefined })),
  ];
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//persona//Weekly Calendar//ZH', 'CALSCALE:GREGORIAN'];
  for (const { entry, uid, location } of rows) {
    const { start, end } = interval(entry);
    // Keep previously imported events identifiable across the product rename.
    lines.push('BEGIN:VEVENT', `UID:${encodeURIComponent(uid)}@xike.local`, `DTSTAMP:${timestamp(now)}`,
      `DTSTART:${timestamp(start)}`, `DTEND:${timestamp(end)}`, `SUMMARY:${text(entry.title)}`);
    if (location) lines.push(`LOCATION:${text(location)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { count: rows.length, content: lines.map(fold).join('\r\n') + '\r\n' };
}
