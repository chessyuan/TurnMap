import type { SearchDocument, SearchField } from '../indexing/document';
import { foldText, type Span } from '../indexing/text';

export type FullTextOptions = { readonly field?: SearchField; readonly fuzzy?: boolean;
  readonly sort?: 'relevance' | 'oldest' | 'newest' };

function withinOneEdit(left: string, right: string): boolean {
  const a = Array.from(left), b = Array.from(right);
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length >= b.length) i++;
    if (b.length >= a.length) j++;
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function occurrences(text: string, needle: string, overlapping = false): Span[] {
  const hits: Span[] = [];
  let from = 0;
  while (from < text.length) {
    const start = text.indexOf(needle, from);
    if (start < 0) break;
    const end = start + needle.length;
    hits.push({ start, end });
    from = overlapping ? start + 1 : end;
  }
  return hits;
}

function union(spans: Span[]): Span[] {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: Span[] = [];
  for (const span of spans) {
    const last = result.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else result.push({ ...span });
  }
  return result;
}

export function fuzzyEligible(term: string) {
  return Array.from(term).length >= 3 && /^[\p{L}\p{M}\p{N}_]+$/u.test(term);
}

export function matchTerms(source: string, fields: SearchDocument['fields'], terms: string[],
  literal: boolean, field: SearchField, fuzzy: boolean) {
  if (literal) {
    const spans = occurrences(source, terms[0]!);
    return spans.length ? { spans, score: 0 } : null;
  }
  const norm = foldText(source, true);
  const spans: Span[] = [];
  let score = 0;
  const classify = (span: Span) => {
    const inside = (zones: Span[]) => zones.some((zone) => zone.start <= span.start && zone.end >= span.end);
    const heading = inside(fields.heading), code = inside(fields.code);
    if ((field === 'heading' && !heading) || (field === 'code' && !code)) return -1;
    return heading ? 6 : code ? 3 : 0;
  };
  let words: RegExpMatchArray[] | undefined;
  for (const term of terms) {
    let best = 0;
    const add = (span: Span, exact: boolean) => {
      const raw = { start: norm.starts[span.start]!, end: norm.ends[span.end - 1]! };
      const weight = classify(raw);
      if (weight < 0) return;
      spans.push(raw);
      best = Math.max(best, (exact ? 16 : 4) + weight);
    };
    for (const span of occurrences(norm.text, term, field !== 'body')) add(span, true);
    if (!best && fuzzy && fuzzyEligible(term)) {
      words ??= [...norm.text.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)];
      for (const word of words) {
        if (withinOneEdit(term, word[0])) add({ start: word.index!, end: word.index! + word[0].length }, false);
      }
    }
    if (!best) return null;
    score += best;
  }
  return { score, spans: union(spans) };
}

export function excerpt(source: string, spans: Span[]) {
  const first = spans[0]!;
  let start = Math.max(0, first.start - 40);
  let end = Math.min(source.length, Math.max(start + 160, first.end));
  if (start > 0 && /[\uDC00-\uDFFF]/.test(source[start]!)) start--;
  if (end < source.length && /[\uDC00-\uDFFF]/.test(source[end]!)) end++;
  return { excerpt: source.slice(start, end),
    ranges: spans.filter((span) => span.start >= start && span.end <= end)
      .map((span) => ({ start: span.start - start, end: span.end - start })) };
}
