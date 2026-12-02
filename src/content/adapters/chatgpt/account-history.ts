import type { ConversationHistorySource, ConversationMetadata, HistoryTranscript, Result } from '../../../shared';
import { asFailure, chatId, HistoryError, incomplete, metadata, object, parseHistoryTranscript, projectBranch, site, textId } from './transcript';

export { parseHistoryTranscript } from './transcript';

type Reader = (path: string) => Promise<unknown>;

class HttpFailure extends HistoryError {
  constructor(readonly status: number) {
    super(status === 404 ? 'NOT_FOUND' : status === 429 ? 'BUSY' : 'UNAVAILABLE', status === 401 || status === 403 ?
      '请在 ChatGPT 标签页登录并确认可访问当前工作区。' : status === 429 ?
      'ChatGPT 暂时限制了历史读取频率，请稍后再试。' : 'ChatGPT 未能提供所选历史记录。');
  }
}
function changed(): never {
  throw new HistoryError('STALE_CURSOR', 'ChatGPT 历史分页在读取期间发生变化，请重新读取。');
}
function cancelled(): HistoryError {
  return new HistoryError('ABORTED', '已取消读取 ChatGPT 历史。');
}

async function getJson(path: string, signal: AbortSignal, headers: Headers): Promise<unknown> {
  if (signal.aborted) throw cancelled();
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal.addEventListener('abort', stop, { once: true });
  const deadline = setTimeout(stop, 45_000);
  try {
    const response = await fetch(site + path, {
      method: 'GET', mode: 'same-origin', redirect: 'error', credentials: 'same-origin', cache: 'no-store',
      headers, signal: ctrl.signal,
    });
    if (!response.ok) throw new HttpFailure(response.status);
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw cancelled();
    if (ctrl.signal.aborted) throw new HistoryError('UNAVAILABLE', 'ChatGPT 历史读取超时，请稍后重试。');
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
  }
}

async function inSession<T>(signal: AbortSignal, run: (get: Reader) => Promise<T>): Promise<Result<T>> {
  try {
    if (signal.aborted) throw cancelled();
    if (window.top !== window || window.location.origin !== site) {
      throw new HistoryError('UNSUPPORTED_PAGE', '请从 ChatGPT 标签页读取账号历史。');
    }
    // The web app's current workspace and credentials stay in this operation on the site.
    const session = await getJson('/api/auth/session', signal, new Headers({ Accept: 'application/json' }));
    if (!object(session) || !textId(session.accessToken)) throw new HttpFailure(401);
    const headers = new Headers({ Accept: 'application/json', Authorization: 'Bearer ' + session.accessToken });
    if (object(session.account) && chatId(session.account.id)) headers.set('ChatGPT-Account-ID', session.account.id);
    return { ok: true, value: await run(path => getJson(path, signal, headers)) };
  } catch (error) { return asFailure(error); }
}

async function cursorPages(get: Reader, path: string, itemKey: (item: Record<string, unknown>) => string) {
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: unknown = await get(cursor === null ? path : path + '&cursor=' + encodeURIComponent(cursor));
    if (!object(page) || !Array.isArray(page.items)) return incomplete();
    const previous = ids.size;
    for (const item of page.items) {
      if (!object(item)) return incomplete();
      ids.add(itemKey(item));
    }
    if (cursor !== null && page.items.length && ids.size === previous) return changed();
    if (page.cursor == null) return;
    if (!textId(page.cursor) || cursors.has(page.cursor) || ids.size === previous) return changed();
    cursor = page.cursor;
    cursors.add(cursor);
  } while (true);
}

async function listProjects(get: Reader, catalog: Map<string, ConversationMetadata>) {
  const projects = new Set<string>();
  try {
    await cursorPages(get, '/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=0', item => {
      const outer = item.gizmo;
      const project = object(outer) && object(outer.gizmo) ? outer.gizmo : outer;
      if (!object(project) || !chatId(project.id)) return incomplete();
      if (project.id.startsWith('g-p-')) projects.add(project.id);
      return project.id;
    });
  } catch (error) {
    if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) return;
    throw error;
  }
  for (const projectId of projects) {
    await cursorPages(get, '/backend-api/gizmos/' + projectId + '/conversations?gizmo=' + projectId + '&limit=50', item => {
      const chat = metadata(item);
      if (!catalog.has(chat.conversationId)) catalog.set(chat.conversationId, chat);
      return chat.conversationId;
    });
  }
}

async function listKind(get: Reader, archived: boolean, catalog: Map<string, ConversationMetadata>) {
  const seen = new Set<string>();
  let offset = 0;
  let total: number | undefined;
  while (true) {
    const params = new URLSearchParams({ offset: String(offset), limit: '100', order: 'updated', is_archived: String(archived) });
    const page = await get('/backend-api/conversations?' + params);
    if (!object(page) || !Array.isArray(page.items)) return incomplete();
    if (page.offset != null && page.offset !== offset) return changed();
    if (page.total != null) {
      if (typeof page.total !== 'number' || !Number.isSafeInteger(page.total) || page.total < 0) return incomplete();
      if (total !== undefined && total !== page.total) return changed();
      total = page.total;
    }
    if (page.has_more != null && typeof page.has_more !== 'boolean') return incomplete();
    const previous = seen.size;
    for (const item of page.items) {
      if (!object(item)) return incomplete();
      const chat = metadata(item);
      seen.add(chat.conversationId);
      if (!catalog.has(chat.conversationId)) catalog.set(chat.conversationId, chat);
    }
    offset += page.items.length;
    if (page.items.length && previous === seen.size) return changed();
    if (total !== undefined && (offset > total || (offset === total && seen.size !== total))) return changed();
    if (page.has_more === true && (!page.items.length || offset === total)) return changed();
    if (page.has_more === false || !page.items.length) {
      if (total !== undefined && offset !== total) return changed();
      return;
    }
    if (offset === total) return;
  }
}

type Page = { rows: Record<string, unknown>[]; before: string | null; tip: string | null; title: string | null };
function historyPage(raw: unknown, id: string, latest: boolean): Page {
  if (!object(raw) || !Array.isArray(raw.messages) || !object(raw.page_info)) return incomplete();
  if (raw.conversation_id != null || raw.id != null) metadata(raw, id);
  const info = raw.page_info;
  if (typeof info.has_previous_page !== 'boolean' || typeof info.has_next_page !== 'boolean' ||
    (latest && info.has_next_page) || (info.has_previous_page && !textId(info.start_cursor))) return incomplete();
  const rows: Record<string, unknown>[] = [];
  const ids = new Set<string>();
  for (const row of raw.messages) {
    if (!object(row) || !textId(row.id) || ids.has(row.id)) return incomplete();
    ids.add(row.id);
    rows.push(row);
  }
  return { rows, before: info.has_previous_page ? String(info.start_cursor) : null,
    tip: textId(raw.current_node) ? raw.current_node : null, title: typeof raw.title === 'string' ? raw.title : null };
}

async function pagedTranscript(get: Reader, id: string, knownTitle: string | null): Promise<HistoryTranscript> {
  const path = '/backend-api/conversations/' + id + '?include_has_versions=true&num_turns=100';
  const raw = await get(path);
  if (object(raw) && object(raw.mapping)) {
    const branch = parseHistoryTranscript(raw, 'account', id);
    if (!branch.ok) throw new HistoryError(branch.error.code, branch.error.message);
    return branch.value;
  }
  const latest = historyPage(raw, id, true);
  const chunks = [latest.rows];
  const known = new Set(latest.rows.map(row => row.id));
  const used = new Set<string>();
  let page = latest;
  let tip = latest.tip;
  while (page.before !== null) {
    if (used.has(page.before)) return changed();
    used.add(page.before);
    const older = historyPage(await get(path + '&before=' + encodeURIComponent(page.before)), id, false);
    if (tip && older.tip && older.tip !== tip) return changed();
    tip ??= older.tip;
    const overlap = older.rows.findIndex(row => known.has(row.id));
    if (overlap === 0 || !older.rows.length) return changed();
    const fresh = overlap < 0 ? older.rows : older.rows.slice(0, overlap);
    if (overlap > 0 && older.rows.slice(overlap).some((row, index) =>
      JSON.stringify(row) !== JSON.stringify(page.rows[index]))) return changed();
    for (const row of fresh) known.add(row.id);
    chunks.push(fresh);
    page = older;
  }
  // Pages are individual requests. Verify the most recent window still represents
  // the same selected path and content before returning the assembled transcript.
  if (chunks.length > 1 && JSON.stringify(historyPage(await get(path), id, true)) !== JSON.stringify(latest)) return changed();
  return projectBranch(metadata({ id, title: latest.title ?? knownTitle }), chunks.reverse().flat(), 'account');
}

export function createAccountHistory(): ConversationHistorySource {
  return {
    list: signal => inSession(signal, async get => {
      const catalog = new Map<string, ConversationMetadata>();
      await listKind(get, false, catalog);
      await listKind(get, true, catalog);
      await listProjects(get, catalog);
      return [...catalog.values()];
    }),
    read: (id, signal) => {
      if (!chatId(id)) return Promise.resolve(asFailure(new HistoryError('INVALID_INPUT', '对话 ID 无效。')));
      return inSession(signal, async get => {
        let title: string | null = null;
        try {
          const tree = await get('/backend-api/conversation/' + id);
          if (!object(tree)) return incomplete();
          if (tree.id != null || tree.conversation_id != null) title = metadata(tree, id).title;
          const branch = parseHistoryTranscript(tree, 'account', id);
          if (branch.ok) return branch.value;
          if (branch.error.code !== 'ADAPTER_UNAVAILABLE') throw new HistoryError(branch.error.code, branch.error.message);
        } catch (error) {
          if (!(error instanceof HttpFailure && (error.status === 404 || error.status === 405))) throw error;
        }
        return pagedTranscript(get, id, title);
      });
    },
  };
}
