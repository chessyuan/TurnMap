import type { ConversationId, MessageRole, SearchHit, SearchPage, SearchService } from '../../../shared';
import { errorMessage } from './dom';

export class PanelSearch {
  page: SearchPage | null = null;
  busy = false;
  error = '';
  private term = '';
  private role: MessageRole | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private request: AbortController | undefined;

  constructor(
    private readonly conversationId: ConversationId,
    private readonly service: SearchService,
    private readonly redraw: () => void,
  ) {}

  stop() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = undefined;
    this.busy = false;
  }

  start(text: string, role: MessageRole | undefined, delay = 140) {
    this.stop();
    this.term = text.trim();
    this.role = role;
    this.page = null;
    this.error = '';
    this.busy = Boolean(this.term);
    if (this.term) this.timer = setTimeout(() => void this.fetchPage(), delay);
    this.redraw();
  }

  more() {
    if (!this.busy && this.page?.nextCursor) void this.fetchPage(this.page.nextCursor);
  }

  private async fetchPage(cursor?: string) {
    const request = new AbortController();
    this.request = request;
    this.busy = true;
    this.error = '';
    this.redraw();
    try {
      const result = await this.service.search({
        conversationId: this.conversationId, text: this.term, limit: 30,
        ...(this.role ? { role: this.role } : {}), ...(cursor ? { cursor } : {}),
      }, request.signal);
      if (request.signal.aborted) return;
      if (!result.ok) {
        this.error = errorMessage(result.error);
        if (result.error.code === 'STALE_CURSOR') this.page = null;
      } else if (result.value.conversationId !== this.conversationId ||
                 (cursor && this.page?.revision !== result.value.revision)) {
        this.page = null;
        this.error = '结果已过期，请重新搜索。';
      } else {
        const previous = cursor && this.page ? this.page.hits : [];
        this.page = { ...result.value, hits: [...previous, ...result.value.hits] };
      }
    } catch {
      if (!request.signal.aborted) this.error = '搜索服务暂时不可用。';
    } finally {
      if (this.request === request) {
        this.busy = false;
        this.redraw();
      }
    }
  }
}

export function highlightedExcerpt(doc: Document, hit: SearchHit): DocumentFragment {
  const output = doc.createDocumentFragment();
  let offset = 0;
  for (const { start, end } of hit.ranges) {
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        start < offset || start >= end || end > hit.excerpt.length) continue;
    output.append(hit.excerpt.slice(offset, start));
    const mark = doc.createElement('mark');
    mark.textContent = hit.excerpt.slice(start, end);
    output.append(mark);
    offset = end;
  }
  output.append(hit.excerpt.slice(offset));
  return output;
}
