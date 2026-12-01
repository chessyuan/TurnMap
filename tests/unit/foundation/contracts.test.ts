import { expectTypeOf, it } from 'vitest';
import type {
  Bookmark, ChatGPTAdapter, ConversationIndex, ConversationSnapshot, IndexStatus, MessageRef,
  BookmarkUpdate, MessageHeading, MessageRepository, NavigationService, PanelServices,
  Result, SearchHit, SearchPage, SearchService, TopicGroup,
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

it('still accepts v1 panel ports and stored records', () => {
  type LegacyPanel = {
    repository: Pick<MessageRepository, 'watchIndex' | 'putBookmark' | 'removeBookmark'>;
    navigation: Pick<NavigationService, 'locate' | 'backfill'>;
    search: SearchService;
  };
  expectTypeOf<LegacyPanel>().toExtend<PanelServices>();
  expectTypeOf<Omit<Bookmark, 'headingId' | 'tags'>>().toExtend<Bookmark>();
  expectTypeOf<Omit<ConversationIndex, 'bookmarks' | 'topics'>>().toExtend<ConversationIndex>();
  expectTypeOf<BookmarkUpdate>().not.toExtend<{ note: string; tags: readonly string[] }>();
  expectTypeOf<{}>().not.toExtend<BookmarkUpdate>();
});

it('uses one target and one committed revision for the rail and drawer', () => {
  type PanelRepository = PanelServices['repository'];
  type ReadingFeed = NonNullable<PanelServices['navigation']['watchReading']>;
  expectTypeOf<ReadingFeed>().returns.toEqualTypeOf<AsyncIterable<Result<MessageRef | null>>>();
  expectTypeOf<ReadingFeed>().toEqualTypeOf<NonNullable<ChatGPTAdapter['watchReading']>>();
  expectTypeOf<ConversationIndex['items'][number]['headings']>().toEqualTypeOf<readonly MessageHeading[] | undefined>();
  expectTypeOf<ConversationIndex['topics']>().toEqualTypeOf<readonly TopicGroup[] | undefined>();
  expectTypeOf<NonNullable<PanelRepository['putBookmarkDetails']>>().parameter(1).toEqualTypeOf<BookmarkUpdate>();
  expectTypeOf<NonNullable<PanelRepository['reorderTopics']>>().parameter(2).toEqualTypeOf<number>();
});
