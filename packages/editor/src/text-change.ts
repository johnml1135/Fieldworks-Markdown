import type { TextChange } from './serialize.js';

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The one replacement that turns `prev` into `next` without splitting a surrogate pair; none when they are equal. */
export function computeMinimalChanges(prev: string, next: string): TextChange[] {
  if (prev === next) return [];
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start > 0 && isLowSurrogate(prev.charCodeAt(start))) start--;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)) {
    prevEnd--;
    nextEnd--;
  }
  if (prevEnd < prev.length && isHighSurrogate(prev.charCodeAt(prevEnd - 1))) {
    prevEnd++;
    nextEnd++;
  }
  return [{ from: start, to: prevEnd, insert: next.slice(start, nextEnd) }];
}
