export type Span = { start: number; end: number };

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Map folded UTF-16 offsets back to whole original graphemes. */
export function foldText(source: string, offsets = false) {
  const starts: number[] = [];
  const ends: number[] = [];
  let text = '';
  const append = (value: string, start: number, end: number) => {
    for (const character of value) {
      const whitespace = /\s/u.test(character);
      if (whitespace && text.endsWith(' ')) {
        if (offsets) ends[ends.length - 1] = end;
        continue;
      }
      const part = whitespace ? ' ' : character;
      text += part;
      if (offsets) for (let i = 0; i < part.length; i++) { starts.push(start); ends.push(end); }
    }
  };
  if (/^[\x00-\x7f]*$/.test(source)) {
    for (let i = 0; i < source.length; i++) append(source[i]!.toLowerCase(), i, i + 1);
  } else {
    for (const { segment, index } of graphemes.segment(source)) {
      append(segment.normalize('NFKC').toLowerCase(), index, index + segment.length);
    }
  }
  return { text, starts, ends };
}

/** Trigrams support arbitrary substrings; the two suffixes enable prefix lookup for short queries. */
export function gramKeys(text: string, field: string, keys: Set<string>) {
  for (let i = 0; i < text.length; i++) keys.add(field + text.slice(i, i + 3));
}

export function titleKeys(id: string, title: string | null): string[][] {
  const keys = new Set<string>();
  if (title) gramKeys(foldText(title).text, '', keys);
  return Array.from(keys, (key) => [id, key]);
}

/** A whitespace-normalized preview of up to 120 Unicode code points. */
export function messagePreview(text: string) {
  const first: string[] = [];
  let space = false;
  for (const char of text) {
    if (/\s/u.test(char)) { space = first.length > 0; continue; }
    if (space) { first.push(' '); space = false; }
    if (first.length < 120) first.push(char);
    if (first.length === 120) break;
  }
  return first.join('');
}
