import type { FeatureContext, FeatureDataService, HistoryTranscript, MessageRole, Result } from '../../../shared';
import { createConversationPicker } from '../settings/conversation-picker';
import { action, element, field, notice, option, report } from '../settings/controls';
import { createBatchControls } from './batch-controls';
import { collectExport, collectHistoryExport, type ExportDocument, type ExportScope } from './document';
import { downloadBlob } from './download';
import { serializeExport, type ExportFormat } from './formats';

export function mountExport(container: HTMLElement, data: FeatureDataService, context: FeatureContext, signal: AbortSignal): void {
  if (signal.aborted) return;
  const doc = container.ownerDocument;
  const form = element(doc, 'form', 'group tm-export');
  const picker = createConversationPicker(doc, data, '导出会话', context.conversationId, signal, selectionChanged);
  function addField(name: string, control: HTMLElement) {
    const label = field(doc, name, control);
    form.append(label);
    return label;
  }
  function options(select: HTMLSelectElement, values: readonly (readonly [string, string])[]) {
    select.replaceChildren(...values.map(([value, label]) => option(doc, value, label)));
  }
  const mode = element(doc, 'select');
  options(mode, [['single', '单个对话'], ['batch', '批量打包 ZIP']]);
  mode.value = 'single';
  addField('导出方式', mode);
  const format = element(doc, 'select');
  const batch = createBatchControls(doc, data, picker, signal, format, mode);
  form.append(picker.root, batch.list);
  const kind = element(doc, 'select');
  const kindField = addField('导出范围', kind);
  options(kind, [['conversation', '完整对话'], ['indexed', '仅导出本地已收录内容'], ['bookmarks', '收藏节点'],
    ['topics', '主题'], ['search', '搜索结果']]);
  const source = element(doc, 'select');
  const sourceField = addField('完整对话来源', source);
  const topic = element(doc, 'select');
  const query = element(doc, 'input'); query.type = 'search';
  const role = element(doc, 'select');
  const topicField = addField('导出主题', topic);
  const queryField = addField('搜索关键词', query);
  const roleField = addField('搜索角色', role);
  options(role, [['', '全部角色'], ['user', '用户'], ['assistant', 'AI']]);
  addField('文件格式', format);
  options(format, [['markdown', 'Markdown (.md)'], ['json', 'JSON (.json)'], ['html', 'HTML (.html)']]);
  const coverage = notice(doc);
  const submit = action(doc, '下载文件', 'button primary'); submit.type = 'submit';
  const actions = element(doc, 'div', 'actions'); actions.append(submit);
  const status = notice(doc);
  form.append(coverage, actions, status, batch.output); container.append(form);
  let selectedId = '';
  let listedByAccount = false;
  let listedInFile = false;
  let accountVersion = 0;
  let checkedLocal: string | undefined;
  let coverageVersion = 0;
  let localReady = false;
  let localSummary = '';
  let localError = false;
  let exporting: AbortController | undefined;
  query.value = context.query ?? '';
  role.value = context.role ?? '';
  kind.value = query.value ? 'search' : 'conversation';

  function update() {
    const multiple = mode.value === 'batch';
    kindField.hidden = coverage.hidden = actions.hidden = status.hidden = multiple;
    const full = kind.value === 'conversation';
    const selected = picker.selected;
    topicField.hidden = multiple || kind.value !== 'topics';
    queryField.hidden = roleField.hidden = multiple || kind.value !== 'search';
    sourceField.hidden = multiple || !full || !selected || !data.history;
    source.disabled = source.options.length <= 1;
    query.required = !multiple && kind.value === 'search';
    submit.disabled = multiple || !selected || !!exporting || (full ? !data.history : !selected.local || !localReady) ||
      (query.required && !query.value.trim());
    if (!selected) { report(coverage, ''); return; }
    if (full) {
      report(coverage, !data.history ? '完整对话来源不可用。可选择仅导出本地已收录内容。' :
        '完整对话包含所选来源当前分支的用户和 AI 消息。文件会注明数据来源、消息数量及非文本内容。', !data.history);
    } else if (selected.local) report(coverage, localSummary, localError);
    else if (picker.localState === 'loading') report(coverage, '正在读取本地目录…');
    else if (picker.localState === 'error') report(coverage, '无法核实这条对话的本地索引。', true);
    else report(coverage, '这条对话尚无本地索引。可选择“完整对话”。');
  }

  async function readCoverage() {
    const id = picker.select.value;
    if (!picker.selected?.local || kind.value === 'conversation' || checkedLocal === id) return;
    const version = ++coverageVersion;
    checkedLocal = id;
    localReady = false;
    localError = false;
    localSummary = '正在读取本地索引…';
    update();
    try {
      const [counts, index] = await Promise.all([data.getCoverage(id, signal), data.getIndex(id, signal)]);
      if (signal.aborted || version !== coverageVersion) return;
      if (!counts.ok || !index.ok || !index.value) {
        localError = true;
        localSummary = !counts.ok ? counts.error.message : !index.ok ? index.error.message : '未找到本地索引。';
      } else {
        const c = counts.value;
        options(topic, [['', '全部主题'], ...(index.value.topics ?? []).map(t => [t.id, t.title] as const)]);
        localSummary = '数据完整性 · ' + (c.historyStartReached ? '已观测到对话开头' : '历史起点未知') +
          '。已收录 ' + c.loadedCount + ' 条，全文索引已完成 ' + c.indexedCount + ' 条。';
        localReady = true;
      }
    } catch {
      if (signal.aborted || version !== coverageVersion) return;
      localError = true; localSummary = '读取本地索引失败，请重新选择导出范围。';
    }
    update();
  }

  function stopDownload() {
    exporting?.abort();
    exporting = undefined;
    report(status, '');
  }
  function selectionChanged(verifiedId?: string) {
    if (accountVersion !== picker.accountVersion) {
      accountVersion = picker.accountVersion;
      if (exporting && kind.value === 'conversation' && source.value === 'account') stopDownload();
    }
    if (mode.value === 'batch') { batch.render(verifiedId); return; }
    const id = picker.select.value;
    const selected = picker.selected;
    const hasAccount = !!(selected?.account || selected?.link);
    const hasFile = !!selected?.archive;
    if (id !== selectedId || hasAccount !== listedByAccount || hasFile !== listedInFile || verifiedId === id) {
      const previousSource = source.value;
      const priorSource = id === selectedId && hasFile === listedInFile ? source.value : '';
      const choices: [string, string][] = [];
      if (hasFile) choices.push(['archive', '官方导出文件']);
      if (hasAccount || !hasFile) choices.push(['account', 'ChatGPT 账号']);
      options(source, choices);
      source.value = verifiedId === id ? 'account' : choices.some(([key]) => key === priorSource) ? priorSource : choices[0]![0];
      // Finishing account pagination may add a badge while a valid download is in progress.
      if (id !== selectedId || (kind.value === 'conversation' && previousSource !== source.value)) stopDownload();
      selectedId = id; listedByAccount = hasAccount; listedInFile = hasFile;
    }
    if (checkedLocal !== id || !selected?.local) {
      coverageVersion++;
      checkedLocal = undefined;
      localReady = false;
      localSummary = '';
      options(topic, [['', '全部主题']]);
    }
    update();
    void readCoverage();
  }

  function changed() { stopDownload(); update(); }
  mode.onchange = () => {
    stopDownload();
    const multiple = mode.value === 'batch';
    batch.setActive(multiple);
    picker.setBatchMode(multiple);
    update();
  };
  kind.onchange = () => {
    if (localError) checkedLocal = undefined;
    changed(); void readCoverage();
  };
  source.onchange = role.onchange = format.onchange = topic.onchange = query.oninput = changed;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || signal.aborted) return;
    const ctrl = exporting = new AbortController();
    const id = picker.select.value;
    const full = kind.value === 'conversation';
    const origin = source.value as HistoryTranscript['source'];
    const output = format.value as ExportFormat;
    const scope: ExportScope = kind.value === 'search'
      ? { kind: 'search', text: query.value.trim(), ...(role.value && { role: role.value as MessageRole }) }
      : kind.value === 'topics' ? { kind: 'topics', ...(topic.value && { topicId: topic.value }) }
      : { kind: kind.value === 'bookmarks' ? 'bookmarks' : 'conversation' };
    update();
    report(status, full ? '正在读取完整对话…' : '正在读取本地索引…');
    try {
      const result = full ? await readFull() : await collectExport(data, id, scope, ctrl.signal);
      if (ctrl.signal.aborted || signal.aborted) return;
      if (!result.ok) {
        report(status, (full ? '完整对话读取失败。' : '') + result.error.message, true);
        return;
      }
      const file = serializeExport(result.value, output);
      downloadBlob(doc, new Blob([file.source], { type: file.type }), file.filename);
      report(status, '已生成 ' + file.filename + '。' + result.value.completeness);
    } catch {
      if (!ctrl.signal.aborted && !signal.aborted) report(status, full ? '完整对话导出失败，请重试或选择其他来源。' : '生成文件失败，请重试。', true);
    } finally { if (exporting === ctrl) exporting = undefined; if (!signal.aborted) update(); }

    async function readFull(): Promise<Result<ExportDocument>> {
      const transcript = await picker.readHistory(id, ctrl.signal, origin);
      if (!transcript.ok) return transcript;
      if (transcript.value.metadata.conversationId !== id || transcript.value.source !== origin) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: '返回的对话或来源与选择不符，请刷新后重试。' } };
      }
      return collectHistoryExport(data, transcript.value, ctrl.signal);
    }
  };
  signal.addEventListener('abort', () => { exporting?.abort(); form.remove(); }, { once: true });
  picker.start();
}
