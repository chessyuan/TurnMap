import { HistoryError, object, site, textId } from './transcript';

export type CatalogReader = (path: string) => Promise<unknown>;
type PageMode = 'offset' | 'sidebar' | 'project';

function invalidPage(): never {
  throw new HistoryError('ADAPTER_UNAVAILABLE', '站点返回了无法确认的目录格式。');
}
function stalled(): never {
  throw new HistoryError('STALE_CURSOR', '站点未提供可继续的目录分页位置。');
}
function nextCursor(page: Record<string, unknown>): string | null {
  const value = Object.hasOwn(page, 'next_cursor') ? page.next_cursor : page.cursor;
  if (value == null || value === '') return null;
  if (textId(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return invalidPage();
}

/** Directory totals can cover other buckets or change during enumeration. */
export async function readCatalogPages(get: CatalogReader, path: string, mode: PageMode,
  accept: (item: Record<string, unknown>) => string, warnUnrecognized: () => void) {
  const url = new URL(path, site);
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor = mode === 'project' ? '0' : null;
  let offset = 0;
  let idlePages = 0;
  while (true) {
    if (cursor !== null) {
      if (cursors.has(cursor)) return stalled();
      cursors.add(cursor);
      url.searchParams.set('cursor', cursor);
    } else if (mode === 'offset') {
      url.searchParams.set('offset', String(offset));
    }
    const page = await get(url.pathname + url.search);
    if (!object(page) || !Array.isArray(page.items)) return invalidPage();
    const before = ids.size;
    for (const item of page.items) {
      try {
        if (!object(item)) invalidPage();
        ids.add(accept(item));
      } catch (e) {
        if (!(e instanceof HistoryError)) throw e;
        warnUnrecognized();
      }
    }
    if (page.has_more != null && typeof page.has_more !== 'boolean') return invalidPage();
    if (cursor === null && mode === 'offset' && page.offset != null &&
      page.offset !== offset && page.offset !== String(offset)) return stalled();
    if (page.has_more === false) return;
    const next = nextCursor(page);
    if (next !== null) {
      if (next === '0' && page.has_more !== true && (!page.items.length || page.cursor === 0 && page.next_cursor == null)) return;
      // Some legitimate windows contain only duplicates or no visible chats. A
      // new cursor allows these to advance. Repeated tokens stop immediately.
      idlePages = ids.size > before ? 0 : idlePages + 1;
      if (idlePages > 2) return stalled();
      cursor = next;
      url.searchParams.delete('offset');
      continue;
    }
    if (mode !== 'offset' || cursor !== null) {
      if (page.has_more === true) return stalled();
      if (page.items.length && !Object.hasOwn(page, 'cursor') && !Object.hasOwn(page, 'next_cursor')) return invalidPage();
      return;
    }
    if (!page.items.length) {
      if (page.has_more === true) return stalled();
      return;
    }
    idlePages = ids.size > before ? 0 : idlePages + 1;
    if (idlePages > 2) return stalled();
    offset += page.items.length;
    const limit = typeof page.limit === 'number' && page.limit > 0 ? page.limit : Number(url.searchParams.get('limit'));
    // A short page and a matching count are supporting end signals. If the
    // count differs, continue to an explicit end or empty page.
    if (page.has_more !== true && page.items.length < limit && offset === page.total && ids.size === offset) return;
  }
}
