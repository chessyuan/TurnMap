import type { ConversationMetadata, Result, SearchHit, SearchPage, SearchQuery, SearchService } from '../../shared';
import { foldText, type Span } from '../../shared/indexing/text';
import { candidates } from './postings';
import { excerpt, matchTerms, type FullTextOptions } from '../../shared/search/match';
import { Connection, conversation, pageCursor, pageOffset } from './connection';
import { coverage, summary, type Counts, type Coverage, type StoredMessage } from './records';
import { get, request, requireFound, requireInput, validId } from './transaction';

type NumberedHit = SearchHit & { readonly messageNumber: number; readonly score: number; readonly messageRanges: readonly Span[] };
type DetailedPage = Omit<SearchPage, 'hits'> & { readonly hits: readonly NumberedHit[]; readonly coverage: Coverage;
  readonly searchedMessageCount: number; readonly candidateCount: number };

export function searches(io: Connection) {
  const find = (query: SearchQuery, literal: boolean, options: FullTextOptions, signal?: AbortSignal): Promise<Result<DetailedPage>> =>
    io.read(['conversations', 'indexMetadata', 'messages', 'searchDocuments'], signal, async (tx) => {
      const { conversationId: id, role, limit } = query;
      const field = options.field ?? 'body', fuzzy = options.fuzzy ?? false;
      const sort = literal ? 'oldest' : options.sort ?? 'relevance';
      requireInput(validId(id) && typeof query.text === 'string' && query.text.trim().length &&
        Number.isInteger(limit) && limit >= 1 && limit <= 100 && (role === undefined || ['user', 'assistant'].includes(role)) &&
        ['body', 'heading', 'code'].includes(field) && ['oldest', 'newest', 'relevance'].includes(sort) &&
        typeof fuzzy === 'boolean', 'Invalid search query.');
      const terms = literal ? [query.text.trim()] : [...new Set(foldText(query.text).text.trim().split(' '))];
      requireInput(terms.every((term) => term.length > 0), 'Empty normalized query.');
      const row = await conversation(tx, id), counts = requireFound(await get<Counts>(tx, 'indexMetadata', id));
      const identity = JSON.stringify(['search', id, literal, terms, role ?? null, field, fuzzy, sort]);
      const from = pageOffset(query.cursor, identity, row);
      const docs = tx.objectStore('searchDocuments');
      const order = new Map(row.messageIds.map((key, i) => [key, i + 1]));
      const byRole = docs.index('byRole');
      let eligible = counts.indexed;
      if (role) {
        eligible = row.branch ? (await request(byRole.getAllKeys([id, role])))
          .filter(key => Array.isArray(key) && order.has(key[1] as string)).length : await request(byRole.count([id, role]));
      }
      const matches = await candidates(docs.index('byTerm'), id, field[0]!, terms, fuzzy);
      const keys = row.branch ? matches.filter(key => order.has(key)) : matches;
      if (sort !== 'relevance') keys.sort((a, b) => (order.get(a)! - order.get(b)!) * (sort === 'oldest' ? 1 : -1));
      const hits: NumberedHit[] = [];
      for (let at = 0; at < keys.length; at += 64) {
        const batch = await Promise.all(keys.slice(at, at + 64).map((key) => get<StoredMessage>(tx, 'messages', [id, key])));
        for (const message of batch) {
          if (!message || message.indexState !== 'indexed' || (role && message.role !== role)) continue;
          const result = matchTerms(message.text, message.indexFields!, terms, literal, field, fuzzy);
          if (!result) continue;
          hits.push({ conversationId: id, messageId: message.messageId, role: message.role,
            messageNumber: order.get(message.messageId)!, score: result.score, messageRanges: result.spans,
            ...excerpt(message.text, result.spans) });
        }
        if (sort !== 'relevance' && hits.length > from + limit) break;
      }
      if (sort === 'relevance') hits.sort((a, b) => b.score - a.score || a.messageNumber - b.messageNumber);
      requireInput(from <= hits.length, 'Invalid search offset.');
      return { ...summary(row), coverage: coverage(row, counts), searchedMessageCount: eligible, candidateCount: keys.length,
        hits: hits.slice(from, from + limit), nextCursor: from + limit < hits.length ? pageCursor(identity, row, from + limit) : null };
    });

  const search: SearchService['search'] = async (query, signal) => {
    const found = await find(query, true, {}, signal);
    if (!found.ok) return found;
    const { conversationId, revision, messageCount, historyStartReached, hits, nextCursor } = found.value;
    return { ok: true, value: { conversationId, revision, messageCount, historyStartReached, nextCursor,
      hits: hits.map(({ messageId, role, excerpt, ranges, messageNumber }) =>
        ({ conversationId, messageId, role, excerpt, ranges, ordinal: messageNumber })) } };
  };
  return {
    search,
    searchFullText: (query: SearchQuery, options: FullTextOptions = {}, signal?: AbortSignal) => find(query, false, options, signal),
    searchConversationTitle: (id: string, text: string, signal?: AbortSignal) =>
      io.read(['conversations'], signal, async (tx): Promise<ConversationMetadata | null> => {
        requireInput(validId(id) && typeof text === 'string' && text.trim().length, 'Invalid title query.');
        const terms = foldText(text).text.trim().split(' ');
        const keys = await candidates(tx.objectStore('conversations').index('byTitle'), id, '', terms, false);
        if (!keys.length) return null;
        const row = await conversation(tx, id);
        if (!terms.every((term) => foldText(row.title ?? '').text.includes(term))) return null;
        return { conversationId: id, title: row.title, url: row.url };
      }),
  };
}
