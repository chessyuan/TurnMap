import type { ConversationHistorySource, ConversationMetadata, FeatureDataService, HistoryCatalog, Result } from '../../../shared';
import { createConversationLink } from './conversation-link';
import { action, element, field, notice, option, problem, report } from './controls';

type Catalogs = Pick<FeatureDataService, 'listConversations' | 'history'>;
type Origin = 'local' | 'account' | 'archive' | 'link';
type Entry = Partial<Record<Origin, ConversationMetadata>>;
const labels = { local: '本地', account: '账号', archive: '文件', link: '已验证链接' } satisfies Record<Origin, string>;

function choice(id: string, entry: Entry) {
  const records = [entry.account, entry.link, entry.local, entry.archive];
  const title = records.find(row => row?.title)?.title ?? null;
  const sources = (Object.keys(labels) as Origin[]).filter(key => entry[key]).map(key => labels[key]).join('、');
  return { id, title, sources, hasArchive: !!entry.archive, hasAccount: !!(entry.account || entry.link),
    searchText: [id, ...records.map(row => row?.title ?? '')].join('\n').toLocaleLowerCase() };
}

/** Merges read-only catalogs by the stable conversation ID. Files belong to the page's history source. */
export function createConversationPicker(doc: Document, data: Catalogs, label: string, initialId: string | undefined,
  signal: AbortSignal, onSelection: (verifiedId?: string) => void) {
  const root = element(doc, 'div', 'conversation-picker');
  const search = element(doc, 'input');
  search.type = 'search';
  search.placeholder = '标题或会话 ID';
  const select = element(doc, 'select');
  const selectField = field(doc, label, select);
  const counts = notice(doc);
  const accountStatus = notice(doc);
  const localStatus = notice(doc);
  const fileStatus = notice(doc);
  const warnings = element(doc, 'ul', 'catalog-warnings');
  warnings.hidden = true;
  const link = createConversationLink(doc, data.history, signal, id => {
    requestedId = id;
    search.value = batchMode ? id : '';
    rebuild(id);
  });
  const refresh = action(doc, '刷新账号列表');
  const files = element(doc, 'input');
  files.type = 'file';
  files.multiple = true;
  files.accept = '.zip,.json,application/zip,application/json,application/x-zip-compressed';
  const sourceTools = element(doc, 'details', 'source-tools');
  sourceTools.append(element(doc, 'summary', '', '从官方导出文件读取'), field(doc, '选择官方导出 ZIP 或 JSON', files,
    '可直接选择 ChatGPT 官方导出的 ZIP，也可选择一个或多个 conversations*.json。文件仅在当前设置页读取。'), fileStatus);
  const catalogTools = element(doc, 'div', 'catalog-tools');
  catalogTools.append(counts, refresh);
  root.append(field(doc, '搜索对话', search), selectField, catalogTools, localStatus, accountStatus, warnings, link.root, sourceTools);
  sourceTools.hidden = !data.history?.loadFiles;
  refresh.hidden = !data.history;

  let local: readonly ConversationMetadata[] = [];
  let account: readonly ConversationMetadata[] = [];
  let archive: readonly ConversationMetadata[] = [];
  const entries = new Map<string, Entry>();
  let choices = new Map<string, ReturnType<typeof choice>>();
  let matches: ReturnType<typeof choice>[] = [];
  let batchMode = false;
  let requestedId = initialId ?? '';
  let localRun = 0;
  let localState: 'loading' | 'ready' | 'error' = 'loading';
  let accountState: 'loading' | 'ready' | 'partial' | 'error' = 'loading';
  let accountRequest: AbortController | undefined;
  let accountVersion = 0;
  let loadingFiles = false;
  let fileFailed = false;
  let locked = false;

  function availability() {
    select.disabled = locked || !entries.size;
    search.disabled = refresh.disabled = locked;
    files.disabled = locked || loadingFiles;
    link.setLocked(locked);
  }

  function render(verifiedId?: string) {
    const needle = search.value.trim().toLocaleLowerCase();
    matches = [...choices.values()].filter(row => !needle || row.searchText.includes(needle));
    if (!batchMode) {
      const options = doc.createDocumentFragment();
      options.append(option(doc, '', '请选择对话'));
      for (const { id, title, sources } of matches) {
        options.append(option(doc, id, (title ? title + ' · ' + id : id) + '（' + sources + '）'));
      }
      select.replaceChildren(options);
      select.value = requestedId;
      if (!select.value) select.selectedIndex = 0;
    }
    const localText = localState === 'ready' ? String(local.length) : localState === 'loading' ? '读取中' : '读取失败';
    const accountText = !data.history ? '未连接' : accountState === 'partial' ? account.length + '（部分）' : accountState === 'ready' ? String(account.length) :
      accountState === 'loading' ? '读取中' : '读取失败';
    const summary = '本地 ' + localText + ' · 账号 ' + accountText + ' · 文件 ' + archive.length +
      (link.verified.size ? ' · 已验证链接 ' + link.verified.size : '');
    counts.textContent = (needle ? '匹配 ' + matches.length + ' / ' : '共 ') + entries.size + ' 个对话　' + summary;
    availability();
    onSelection(verifiedId);
  }

  function rebuild(verifiedId?: string) {
    entries.clear();
    const links = Array.from(link.verified.values(), entry => entry.metadata);
    for (const [source, rows] of [['local', local], ['account', account], ['archive', archive], ['link', links]] as const) {
      for (const metadata of rows) {
        const entry = entries.get(metadata.conversationId) ?? {};
        entry[source] = metadata;
        entries.set(metadata.conversationId, entry);
      }
    }
    choices = new Map(Array.from(entries, ([id, entry]) => [id, choice(id, entry)]));
    render(verifiedId);
  }

  async function refreshLocal() {
    const run = ++localRun;
    try {
      const result = await data.listConversations(signal);
      if (signal.aborted || run !== localRun) return;
      localState = result.ok ? 'ready' : 'error';
      local = result.ok ? result.value : [];
      report(localStatus, result.ok ? '' : '本地目录读取失败。' + problem(result.error), !result.ok);
    } catch {
      if (signal.aborted || run !== localRun) return;
      localState = 'error'; local = [];
      report(localStatus, '本地目录读取失败，请重新打开本分区。', true);
    }
    rebuild();
  }

  async function refreshAccount() {
    if (!data.history || signal.aborted) return;
    accountRequest?.abort();
    const request = accountRequest = new AbortController();
    accountVersion++;
    accountState = 'loading';
    // The next request may use a different workspace. Only retain files explicitly supplied by this tab and local rows.
    account = []; link.reset();
    warnings.replaceChildren(); warnings.hidden = true;
    report(accountStatus, '');
    rebuild();
    try {
      const result = await catalog(data.history, request.signal);
      if (request.signal.aborted) return;
      if (result.ok) {
        account = [...new Map(result.value.conversations.map(row => [row.conversationId, row])).values()];
        const issues = [...new Set(result.value.warnings.filter(Boolean))];
        accountState = issues.length ? 'partial' : 'ready';
        if (issues.length) {
          warnings.replaceChildren(...issues.map(issue => element(doc, 'li', '', issue)));
          warnings.hidden = false;
          report(accountStatus, '账号已找到 ' + account.length + ' 个对话，部分目录未能读取。');
        }
      } else {
        accountState = 'error';
        report(accountStatus, '账号目录读取失败。' + result.error.message + ' 可通过对话链接选择，或读取官方导出文件。', true);
      }
    } catch {
      if (request.signal.aborted) return;
      accountState = 'error'; account = [];
      report(accountStatus, '账号目录读取失败。可刷新账号列表、粘贴对话链接，或读取官方导出文件。', true);
    }
    rebuild();
  }

  files.addEventListener('change', async () => {
    const picked = Array.from(files.files ?? []);
    if (!picked.length || locked || loadingFiles || signal.aborted || !data.history?.loadFiles) return;
    loadingFiles = true;
    availability();
    onSelection();
    report(fileStatus, '正在读取所选文件…');
    try {
      const result = await data.history.loadFiles(picked, signal);
      if (signal.aborted) return;
      fileFailed = !result.ok;
      report(fileStatus, result.ok ? '已读取 ' + result.value + ' 个对话。' : result.error.message, !result.ok);
      archive = data.history.listFiles?.() ?? [];
      rebuild();
    } catch {
      if (!signal.aborted) { fileFailed = true; report(fileStatus, '读取文件失败，请重新选择官方导出的 ZIP 或会话 JSON。', true); }
    } finally {
      loadingFiles = false;
      files.value = '';
      availability();
      if (!signal.aborted) onSelection();
    }
  });

  search.addEventListener('input', () => {
    if (locked) return;
    if (!batchMode) requestedId = select.value;
    render();
    // Filtering a destructive target out requires selecting it again explicitly.
    if (!batchMode) requestedId = select.value;
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); if (!batchMode && !select.disabled) select.focus(); }
  });
  select.addEventListener('change', () => { if (!locked) { requestedId = select.value; onSelection(); } });
  refresh.onclick = () => { if (!locked) void refreshAccount(); };
  signal.addEventListener('abort', () => accountRequest?.abort(), { once: true });
  return {
    root, select, get selected() { return entries.get(select.value); },
    readHistory: link.read,
    get accountVersion() { return accountVersion; },
    get localState() { return localState; },
    get choices() { return choices as ReadonlyMap<string, ReturnType<typeof choice>>; },
    get matches() { return matches as readonly ReturnType<typeof choice>[]; },
    get filter() { return search.value; },
    get loading() { return localState === 'loading' || (data.history !== undefined && accountState === 'loading') || loadingFiles; },
    get incomplete() { return localState === 'error' || accountState === 'error' || accountState === 'partial' || fileFailed; },
    setBatchMode(enabled: boolean) {
      if (batchMode === enabled) return;
      batchMode = enabled;
      selectField.hidden = enabled;
      if (enabled) select.replaceChildren();
      render();
    },
    setLocked(value: boolean) { locked = value; availability(); },
    refreshLocal,
    start() {
      if (signal.aborted) return;
      archive = data.history?.listFiles?.() ?? [];
      rebuild();
      void refreshLocal();
      void refreshAccount();
    },
  };
}

async function catalog(history: ConversationHistorySource, signal: AbortSignal): Promise<Result<HistoryCatalog>> {
  if (history.listCatalog) return history.listCatalog(signal);
  const result = await history.list(signal);
  return result.ok ? { ok: true, value: { conversations: result.value, warnings: [] } } : result;
}
