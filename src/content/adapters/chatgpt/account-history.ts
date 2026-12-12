import type { ConversationHistorySource, ConversationMetadata, HistoryCatalog, HistoryTranscript, Result, TurnMapError } from '../../../shared';
import { readCatalogPages } from './catalog-pages';
import { boundPage, visibleConversations } from './page';
import { asFailure, branchRecords, chatId, directoryItems, HistoryError, incomplete, metadata, object, parseHistoryTranscript, projectBranch, site, textId } from './transcript';
import type { DirectoryPage } from './turn-directory';

export { parseHistoryTranscript } from './transcript';

type Reader = (path: string) => Promise<unknown>;

class HttpFailure extends HistoryError {
  constructor(readonly status: number) {
    super(status === 404 ? 'NOT_FOUND' : status === 429 ? 'BUSY' : 'UNAVAILABLE', status === 401 ?
      '请在 ChatGPT 标签页登录并确认可访问当前工作区。' : status === 403 ? '当前登录会话没有此项的访问权限。' : status === 429 ?
      'ChatGPT 暂时限制了历史读取频率，请稍后再试。' : 'ChatGPT 未能提供所选历史记录。');
  }
}
export function accessDenied(error: TurnMapError) {
  return 'status' in error && (error.status === 401 || error.status === 403);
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

async function inSession<T>(signal: AbortSignal, run: (get: Reader) => Promise<T>, scope?: Record<string, string>): Promise<Result<T>> {
  try {
    if (signal.aborted) throw cancelled();
    if (window.top !== window || window.location.origin !== site) {
      throw new HistoryError('UNSUPPORTED_PAGE', '请从 ChatGPT 标签页读取账号历史。');
    }
    // The web app's current workspace and credentials stay in this operation on the site.
    const session = await getJson('/api/auth/session', signal, new Headers({ Accept: 'application/json' }));
    if (!object(session) || !textId(session.accessToken)) throw new HttpFailure(401);
    const headers = new Headers({ ...scope, Accept: 'application/json', Authorization: 'Bearer ' + session.accessToken });
    if (object(session.account) && chatId(session.account.id)) headers.set('ChatGPT-Account-ID', session.account.id);
    return { ok: true, value: await run(path => getJson(path, signal, headers)) };
  } catch (error) { return asFailure(error); }
}

async function accountCatalog(signal: AbortSignal, partial: boolean): Promise<Result<HistoryCatalog>> {
  const chats = new Map<string, ConversationMetadata>();
  const projects = new Map<string, string>();
  const warnings = new Set<string>();
  let firstError: TurnMapError | undefined;
  function note(scope: string, error: TurnMapError) {
    firstError ??= { code: error.code, message: error.message };
    warnings.add(scope + '未读完。' + error.message);
  }
  function collectChat(item: Record<string, unknown>) {
    const chat = metadata(item);
    if (!chats.has(chat.conversationId) || !chats.get(chat.conversationId)?.title) chats.set(chat.conversationId, chat);
    return chat.conversationId;
  }
  const session = await inSession(signal, async get => {
    async function group(scope: string, path: string, mode: 'offset' | 'sidebar' | 'project',
      collect: (item: Record<string, unknown>) => string) {
      try {
        await readCatalogPages(get, path, mode, collect, () =>
          note(scope, { code: 'ADAPTER_UNAVAILABLE', message: '部分目录项缺少可验证的会话或项目 ID。' }));
      } catch (e) {
        if (signal.aborted) throw cancelled();
        const issue = e instanceof HistoryError ? e : new HistoryError('UNAVAILABLE', '站点未返回可读取的目录。');
        note(scope, issue);
        if (issue.code === 'BUSY' || issue.code === 'ABORTED' || (e instanceof HttpFailure && e.status === 401)) throw issue;
      }
    }
    for (const archived of [false, true]) {
      await group(archived ? '归档对话目录' : '普通对话目录',
        '/backend-api/conversations?limit=100&order=updated&is_archived=' + archived, 'offset', collectChat);
    }
    await group('项目列表', '/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=5', 'sidebar', item => {
      const outer = item.gizmo;
      const project = object(outer) && object(outer.gizmo) ? outer.gizmo : outer;
      if (!object(project) || !chatId(project.id)) return incomplete();
      const kind = project.gizmo_type ?? project.kind ?? item.kind;
      if (kind === 'gpt' || (!project.id.startsWith('g-p-') && kind !== 'snorlax' && kind !== 'project')) return project.id;
      const name = object(project.display) ? project.display.name : project.name;
      projects.set(project.id, textId(name) ? name.trim() : project.id);
      // The sidebar may contain a preview even when access to that project's
      // complete listing subsequently fails. Each preview ID is independently usable.
      for (const preview of [item.conversations, object(outer) ? outer.conversations : null]) {
        if (!object(preview) || !Array.isArray(preview.items)) continue;
        for (const entry of preview.items) {
          if (object(entry) && chatId(entry.conversation_id ?? entry.id)) collectChat(entry);
        }
      }
      return project.id;
    });
    for (const [id, name] of projects) {
      await group('项目「' + name + '」的对话目录',
        '/backend-api/gizmos/' + id + '/conversations?gizmo=' + id + '&limit=50', 'project', collectChat);
    }
  });
  if (signal.aborted) return asFailure(cancelled());
  if (!session.ok) {
    if (session.error.code === 'ABORTED' || session.error.code === 'UNSUPPORTED_PAGE') return session;
    if (!warnings.size) note('账号目录', session.error);
    else warnings.add('其余账号目录未读取。');
    firstError = session.error;
  }
  if (warnings.size && partial) {
    let added = 0;
    for (const chat of visibleConversations(document)) {
      if (!chats.has(chat.conversationId)) { chats.set(chat.conversationId, chat); added++; }
    }
    if (added) warnings.add('已从当前页面和侧栏补充 ' + added + ' 段对话。');
  }
  if (firstError && (!partial || !chats.size)) return { ok: false, error: firstError };
  return { ok: true, value: { conversations: [...chats.values()], warnings: [...warnings] } };
}

type Page = { rows: Record<string, unknown>[]; before: string | null; tip: string | null; title: string | null };
function historyPage(raw: unknown, id: string, latest: boolean, allowMissingNext = false): Page {
  if (!object(raw)) return incomplete();
  if (raw.conversation_id != null || raw.id != null) metadata(raw, id);
  const data = object(raw.conversation) ? raw.conversation : raw;
  if (data !== raw && (data.conversation_id != null || data.id != null)) metadata(data, id);
  const info = data.page_info ?? raw.page_info;
  if (!Array.isArray(data.messages) || !object(info) || typeof info.has_previous_page !== 'boolean' ||
    (typeof info.has_next_page !== 'boolean' && !(allowMissingNext && info.has_next_page === undefined)) ||
    (latest && info.has_next_page) || (info.has_previous_page && !textId(info.start_cursor))) return incomplete();
  const rows: Record<string, unknown>[] = [];
  const ids = new Set<string>();
  for (const record of data.messages) {
    const row = object(record) && object(record.message) ? record.message : record;
    if (!object(row) || !textId(row.id) || ids.has(row.id)) return incomplete();
    ids.add(row.id);
    rows.push(row);
  }
  return { rows, before: info.has_previous_page ? String(info.start_cursor) : null,
    tip: textId(data.current_node) ? data.current_node : null, title: typeof data.title === 'string' ? data.title : null };
}

/** One bounded read of the active conversation. Older pages use the web client's /messages cursor route. */
export function readDirectoryPage(id: string, before: string | null, size: number, owner: string | null,
  signal: AbortSignal): Promise<Result<DirectoryPage>> {
  const active = boundPage(document, id, signal);
  if (!active.ok) return Promise.resolve(active);
  const project = /^\/g\/(g-p-[\w-]+)\/c\//u.exec(location.pathname)?.[1];
  const scope: Record<string, string> = {};
  if (project) scope['ChatGPT-Project-ID'] = project;
  if (owner && chatId(owner)) scope['ChatGPT-Conv-Owner-ID'] = owner;
  return inSession(signal, async get => {
    const path = '/backend-api/conversations/' + encodeURIComponent(id);
    const query = new URLSearchParams({ num_turns: String(size), include_has_versions: 'true' });
    if (before) query.set('before', before);
    let raw: unknown;
    try { raw = await get(path + (before ? '/messages?' : '?') + query); }
    catch (error) {
      if (before || !(error instanceof HttpFailure) || ![400, 404, 405].includes(error.status)) throw error;
      raw = await get('/backend-api/conversation/' + encodeURIComponent(id));
    }
    if (!object(raw)) return incomplete();
    if (raw.conversation_id != null || raw.id != null) metadata(raw, id);
    const data = object(raw.conversation) ? raw.conversation : raw;
    const publicMessageIds: string[] = [];
    if (object(data.mapping)) {
      if (before) return changed();
      const records = branchRecords(data, id);
      return { items: directoryItems(id, records.records, publicMessageIds), publicMessageIds,
        before: null, tip: String(data.current_node), owner: null, fullGraph: true };
    }
    const page = historyPage(raw, id, !before, true);
    const sourceOwner = data.owner ?? data.conversation_owner ?? data.conversation_owner_id ?? data.owner_id ?? raw.owner;
    const ownerId = object(sourceOwner) ? sourceOwner.id : sourceOwner;
    return { items: directoryItems(id, page.rows, publicMessageIds), publicMessageIds,
      before: page.before, tip: page.tip, owner: chatId(ownerId) ? ownerId : owner };
  }, scope);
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
    list: async signal => {
      const result = await accountCatalog(signal, false);
      return result.ok ? { ok: true, value: result.value.conversations } : result;
    },
    listCatalog: signal => accountCatalog(signal, true),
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
