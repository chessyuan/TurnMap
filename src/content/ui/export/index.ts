import type { FeatureContext, FeatureDataService, MessageRole } from '../../../shared';
import { field, option } from '../settings/controls';
import { collectExport, type ExportScope } from './document';
import { serializeExport, type ExportFormat } from './formats';

export function mountExport(container: HTMLElement, data: FeatureDataService, context: FeatureContext, signal: AbortSignal): void {
  if (signal.aborted) return;
  const doc = container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'group tm-export';
  function addField(name: string, control: HTMLElement) {
    const label = field(doc, name, control);
    form.append(label);
    return label;
  }
  function options(select: HTMLSelectElement, values: readonly (readonly [string, string])[]) {
    select.replaceChildren(...values.map(([value, label]) => option(doc, value, label)));
  }
  const conversation = doc.createElement('select');
  const kind = doc.createElement('select');
  const topic = doc.createElement('select');
  const query = doc.createElement('input'); query.type = 'search';
  const role = doc.createElement('select');
  const format = doc.createElement('select');
  addField('导出会话', conversation);
  addField('导出范围', kind);
  options(kind, [['conversation', '完整已索引内容'], ['bookmarks', '收藏节点'], ['topics', '主题'], ['search', '搜索结果']]);
  const topicField = addField('导出主题', topic);
  const queryField = addField('搜索关键词', query);
  const roleField = addField('搜索角色', role);
  options(role, [['', '全部角色'], ['user', '用户'], ['assistant', 'AI']]);
  addField('文件格式', format);
  options(format, [['markdown', 'Markdown (.md)'], ['json', 'JSON (.json)'], ['html', 'HTML (.html)']]);
  const coverage = doc.createElement('p'); coverage.className = 'notice';
  const submit = doc.createElement('button'); submit.type = 'submit'; submit.className = 'button primary'; submit.textContent = '下载文件';
  const actions = doc.createElement('div'); actions.className = 'actions'; actions.append(submit);
  const status = doc.createElement('p'); status.setAttribute('role', 'status');
  form.append(coverage, actions, status); container.append(form);
  let token = 0;
  let ready = false;
  let exporting: AbortController | undefined;
  query.value = context.query ?? '';
  role.value = context.role ?? '';
  kind.value = query.value ? 'search' : 'conversation';

  function update() {
    topicField.hidden = kind.value !== 'topics';
    queryField.hidden = roleField.hidden = kind.value !== 'search';
    query.required = kind.value === 'search';
    submit.disabled = !ready || !conversation.value || !!exporting || (query.required && !query.value.trim());
  }
  async function readCoverage() {
    const current = ++token;
    ready = false; status.textContent = ''; coverage.textContent = '';
    options(topic, [['', '全部主题']]);
    update();
    if (!conversation.value) return;
    const id = conversation.value;
    const [counts, index] = await Promise.all([data.getCoverage(id, signal), data.getIndex(id, signal)]);
    if (signal.aborted || current !== token) return;
    if (!counts.ok || !index.ok || !index.value) {
      status.textContent = !counts.ok ? counts.error.message : !index.ok ? index.error.message : '未找到会话。';
      return;
    }
    const c = counts.value;
    options(topic, [['', '全部主题'], ...(index.value.topics ?? []).map(t => [t.id, t.title] as const)]);
    coverage.textContent = '数据完整性 · ' + (c.historyStartReached ? '已观测到对话开头' : '历史起点未知') +
      '。已收录 ' + c.loadedCount + ' 条，全文索引已完成 ' + c.indexedCount + ' 条。';
    ready = true; update();
  }
  function changed() {
    exporting?.abort();
    status.textContent = '';
    update();
  }
  conversation.onchange = () => { changed(); void readCoverage(); };
  kind.onchange = role.onchange = format.onchange = topic.onchange = query.oninput = changed;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || signal.aborted) return;
    const ctrl = exporting = new AbortController();
    const scope: ExportScope = kind.value === 'search'
      ? { kind: 'search', text: query.value.trim(), ...(role.value && { role: role.value as MessageRole }) }
      : kind.value === 'topics' ? { kind: 'topics', ...(topic.value && { topicId: topic.value }) }
      : { kind: kind.value === 'bookmarks' ? 'bookmarks' : 'conversation' };
    update(); status.textContent = '正在读取已提交的索引…';
    try {
      const result = await collectExport(data, conversation.value, scope, ctrl.signal);
      if (ctrl.signal.aborted || signal.aborted) return;
      if (!result.ok) { status.textContent = result.error.message; return; }
      const file = serializeExport(result.value, format.value as ExportFormat);
      const address = URL.createObjectURL(new Blob([file.source], { type: file.type }));
      const link = doc.createElement('a');
      link.href = address; link.download = file.filename;
      doc.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(address), 1_000);
      status.textContent = '已生成 ' + file.filename + '。' + result.value.completeness;
    } catch {
      if (!ctrl.signal.aborted && !signal.aborted) status.textContent = '生成文件失败，请重试。';
    } finally { if (exporting === ctrl) exporting = undefined; update(); }
  };
  signal.addEventListener('abort', () => { exporting?.abort(); form.remove(); }, { once: true });
  update();
  void data.listConversations(signal).then(async result => {
    if (signal.aborted) return;
    if (!result.ok) { status.textContent = result.error.message; return; }
    const seenTitles = new Set<string>();
    const sharedTitles = new Set<string>();
    for (const chat of result.value) {
      if (!chat.title) continue;
      if (seenTitles.has(chat.title)) sharedTitles.add(chat.title);
      seenTitles.add(chat.title);
    }
    options(conversation, [['', '选择会话'], ...result.value.map(c => [c.conversationId,
      c.title && sharedTitles.has(c.title) ? c.title + ' · ' + c.conversationId : c.title || c.conversationId] as const)]);
    if (context.conversationId) conversation.value = context.conversationId;
    else if (result.value.length === 1) conversation.value = result.value[0]!.conversationId;
    if (!result.value.length) { status.textContent = '尚无已收录的会话。'; return; }
    await readCoverage();
  }).catch(() => { if (!signal.aborted) status.textContent = '无法读取会话索引。'; });
}
