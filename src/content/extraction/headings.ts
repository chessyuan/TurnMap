import type { ConversationMessage, MessageHeading } from '../../shared';

/** The element map stays in the adapter. Only the descriptors cross the shared port. */
export class RenderedHeadings {
  private readonly entries: { element: Element; level: MessageHeading['level']; text: string; key: string; occurrence: number }[] = [];
  private readonly counts = new Map<string, number>();

  add = (element: Element, level: MessageHeading['level'], label: string) => {
    const text = label.trim().replace(/\s+/g, ' ');
    if (!text) return;
    const key = level + ':' + text;
    const occurrence = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, occurrence);
    this.entries.push({ element, level, text, key, occurrence });
  };

  finish() {
    const descriptors: MessageHeading[] = [];
    const targets = new Map<string, Element>();
    for (const { element, level, text, key, occurrence } of this.entries) {
      // Removing one duplicate invalidates the old group instead of moving a saved target to its sibling.
      const id = 'h' + level + ':' + this.counts.get(key) + ':' + occurrence + ':' + text;
      descriptors.push({ id, level, text });
      targets.set(id, element);
    }
    return { descriptors, targets };
  }
}

/** Headings in the adapter's text projection. Offsets address the original UTF-16 string. */
export function extractMarkdownHeadings(text: ConversationMessage['text']) {
  const headings: { level: number; title: string; offset: number }[] = [];
  let fence = '';
  let previous = '';
  let offset = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = '';
      previous = '';
    } else if (marker) {
      fence = marker[1]!;
      previous = '';
    } else {
      const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line);
      const setext = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
      if (atx) {
        headings.push({ level: atx[1]!.length, title: (atx[2] ?? '').replace(/(?:^|\s)#+\s*$/, '').trim(), offset });
      } else if (setext && previous.trim() && !/^( {4}|\t)/.test(previous)) {
        headings.push({ level: setext[1]![0] === '=' ? 1 : 2, title: previous.trim(), offset: offset - previous.length - 1 });
      }
      previous = atx || setext ? '' : raw;
    }
    offset += raw.length + 1;
  }
  return headings;
}
