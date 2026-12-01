import { expectTypeOf, it } from 'vitest';
import type {
  Bookmark, ChatGPTAdapter, ConversationIndex, ConversationSnapshot, IndexStatus, MessageRef,
  MessageRepository, NavigationService, Result, SearchHit, SearchPage, SearchService,
} from '../../../src/shared';

it('connects adapter snapshots and committed index views across the storage boundary', () => {
  expectTypeOf<ChatGPTAdapter['observe']>().returns.toEqualTypeOf<AsyncIterable<Result<ConversationSnapshot>>>();
  expectTypeOf<MessageRepository['applySnapshot']>().parameter(0).toEqualTypeOf<ConversationSnapshot>();
  expectTypeOf<MessageRepository['watchIndex']>().returns.toEqualTypeOf<AsyncIterable<Result<ConversationIndex | null>>>();
});

it('keeps navigation, bookmarks, search hits and history progress interoperable', () => {
  expectTypeOf<NavigationService['locate']>().parameter(0).toEqualTypeOf<MessageRef>();
  expectTypeOf<Bookmark>().toExtend<MessageRef>();
  expectTypeOf<SearchHit>().toExtend<MessageRef>();
  expectTypeOf<SearchService['search']>().returns.toEqualTypeOf<Promise<Result<SearchPage>>>();
  expectTypeOf<NavigationService['backfill']>().returns.toEqualTypeOf<AsyncIterable<IndexStatus>>();
});
