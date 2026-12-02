import type { ConversationMetadata, FeatureDataService } from '../shared';
import { action, element, field, group, notice, option, problem, report } from '../content/ui/settings/controls';

type DataTools = Pick<FeatureDataService, 'getDataUsage' | 'listConversations' | 'clearIndexes' | 'clearBookmarks' | 'resetSettings'>;
type Operation = 'current' | 'indexes' | 'bookmarks' | 'settings';

function bytes(value: number | null) {
  if (value === null) return '暂不可用';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value) + ' ' + units[index];
}

export function mountData(root: HTMLElement, data: DataTools, conversationId: string | undefined, signal: AbortSignal) {
  const doc = root.ownerDocument;
  const storage = group(doc, '存储用量');
  const stats = element(doc, 'dl', 'stats');
  const reload = action(doc, '刷新用量');
  const usageStatus = notice(doc);
  const management = group(doc, '数据操作');
  const select = element(doc, 'select');
  select.setAttribute('aria-label', '目标对话');
  const confirmation = element(doc, 'div', 'confirm');
  confirmation.hidden = true;
  const status = notice(doc);
  const controls = new Map<Operation, HTMLButtonElement>();
  let conversations: readonly ConversationMetadata[] = [];
  let selected = conversationId ?? '';
  let pending: { kind: Operation; id: string; label: string } | null = null;
  let busy = false;
  let sequence = 0;

  function state() {
    select.disabled = busy || !!pending || !conversations.length;
    reload.disabled = busy || !!pending;
    for (const [kind, button] of controls) {
      button.disabled = busy || !!pending || (kind === 'current' && !select.value);
    }
  }

  async function load() {
    const request = ++sequence;
    try {
      const [usage, names] = await Promise.all([data.getDataUsage(signal), data.listConversations(signal)]);
      if (signal.aborted || request !== sequence) return;
      const errors: string[] = [];
      stats.replaceChildren();
      if (usage.ok) {
        const details = [
          ['扩展来源已用空间（估算）', bytes(usage.value.usageBytes)],
          ['浏览器配额（估算）', bytes(usage.value.quotaBytes)],
          ['对话', usage.value.conversationCount], ['已收录消息', usage.value.messageCount],
          ['收藏', usage.value.bookmarkCount], ['个人提示词', usage.value.promptCount],
        ];
        for (const [label, value] of details) {
          const pair = element(doc, 'div');
          pair.append(element(doc, 'dt', '', String(label)), element(doc, 'dd', '', String(value)));
          stats.append(pair);
        }
      } else errors.push(problem(usage.error));
      conversations = names.ok ? names.value : [];
      if (!names.ok) errors.push(problem(names.error));
      select.replaceChildren(option(doc, '', conversations.length ? '请选择对话' : '暂无已收录的对话'));
      // Some chats share a title. Keep their stable IDs visible during selection and confirmation.
      for (const chat of conversations) {
        select.append(option(doc, chat.conversationId, chat.title ? chat.title + ' · ' + chat.conversationId : chat.conversationId));
      }
      select.value = conversations.some(chat => chat.conversationId === selected) ? selected : '';
      report(usageStatus, [...new Set(errors)].join(' '), !!errors.length);
    } catch {
      if (!signal.aborted && request === sequence) report(usageStatus, '读取存储信息失败，请刷新重试。', true);
    } finally { if (!signal.aborted && request === sequence) state(); }
  }

  const labels: Record<Operation, string> = {
    current: '清理当前对话索引', indexes: '清理全部索引', bookmarks: '清理全部收藏', settings: '重置设置',
  };
  const notes: Record<Operation, string> = {
    current: '移除所选对话已收录的正文和搜索索引。',
    indexes: '移除所有对话已收录的正文和搜索索引。',
    bookmarks: '移除所有对话中的消息收藏、标题收藏及其备注和标签。',
    settings: '恢复主题、位置、筛选、轨道、预览和快捷键的默认值。',
  };

  function cancel() {
    if (busy) return;
    const previous = pending?.kind;
    pending = null;
    confirmation.replaceChildren();
    confirmation.hidden = true;
    state();
    if (previous) controls.get(previous)?.focus();
  }

  function ask(kind: Operation) {
    if (pending || busy || (kind === 'current' && !select.value)) return;
    const label = kind === 'current' ? select.selectedOptions[0]!.textContent ?? select.value : labels[kind];
    const target = { kind, label, id: kind === 'current' ? select.value : '' };
    pending = target;
    state();
    report(status, '');
    const title = kind === 'current' ? '确认清理“' + label + '”的索引？' : '确认' + labels[kind] + '？';
    const approve = action(doc, '确认' + labels[kind], 'button danger');
    const dismiss = action(doc, '取消');
    const actions = element(doc, 'div', 'actions');
    actions.append(dismiss, approve);
    confirmation.replaceChildren(element(doc, 'h3', '', title), element(doc, 'p', '', notes[kind]), actions);
    confirmation.hidden = false;
    dismiss.onclick = cancel;
    dismiss.focus();
    approve.onclick = async () => {
      if (pending !== target || busy || signal.aborted) return;
      busy = dismiss.disabled = approve.disabled = true;
      try {
        const result = kind === 'bookmarks' ? await data.clearBookmarks(signal) :
          kind === 'settings' ? await data.resetSettings(signal) :
            await data.clearIndexes(kind === 'current' ? target.id : null, signal);
        if (signal.aborted) return;
        report(status, result.ok ? '已完成' + labels[kind] + '。' : problem(result.error), !result.ok);
      } catch {
        if (!signal.aborted) report(status, '操作未获确认，请刷新查看最新数据。', true);
      } finally {
        busy = false;
        if (!signal.aborted) { cancel(); await load(); }
      }
    };
  }
  confirmation.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); cancel(); }
  });
  select.addEventListener('change', () => { selected = select.value; state(); });
  reload.onclick = () => { void load(); };
  storage.append(stats, usageStatus, reload);
  management.append(field(doc, '目标对话', select));
  for (const kind of ['current', 'indexes', 'bookmarks', 'settings'] as const) {
    const row = element(doc, 'div', 'operation');
    const label = element(doc, 'div', 'field-text');
    label.append(element(doc, 'span', 'field-label', labels[kind]), element(doc, 'small', '', notes[kind]));
    const button = action(doc, kind === 'settings' ? '重置' : '清理', 'button quiet-danger');
    button.setAttribute('aria-label', labels[kind]);
    button.onclick = () => ask(kind);
    controls.set(kind, button);
    row.append(label, button);
    management.append(row);
  }
  management.append(confirmation, status);
  root.append(storage, management);
  state();
  void load();
}
