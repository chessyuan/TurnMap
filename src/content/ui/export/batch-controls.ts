import type { FeatureDataService } from '../../../shared';
import type { createConversationPicker } from '../settings/conversation-picker';
import { action, element, field, notice, option, report } from '../settings/controls';
import { buildHistoryZip, type BatchFailure, type BatchTarget } from './batch';
import { downloadBlob } from './download';
import type { ExportFormat } from './formats';

const pageSize = 30;
type Picker = ReturnType<typeof createConversationPicker>;

export function createBatchControls(doc: Document, data: FeatureDataService, picker: Picker, signal: AbortSignal,
  format: HTMLSelectElement, mode: HTMLSelectElement) {
  const list = element(doc, 'section', 'batch-list');
  list.setAttribute('aria-label', '选择要打包的完整对话');
  const all = action(doc, '全选全部对话');
  const clear = action(doc, '取消全选');
  const count = notice(doc);
  const toolbar = element(doc, 'div', 'actions'); toolbar.append(all, clear, count);
  const scope = element(doc, 'p', 'help');
  const selectionStatus = notice(doc);
  const prior = element(doc, 'select');
  prior.append(option(doc, 'archive', '官方导出文件'), option(doc, 'account', 'ChatGPT 账号'));
  prior.value = 'archive';
  const priorField = field(doc, '批量优先来源', prior, '同一对话在账号和文件中都能找到时，使用这里的来源。');
  const rows = element(doc, 'div', 'batch-rows');
  const more = action(doc, '显示更多对话');
  const empty = element(doc, 'p', 'help', '未找到匹配的对话。');
  list.append(toolbar, scope, selectionStatus, priorField, rows, empty, more);

  const output = element(doc, 'div', 'batch-output');
  const start = action(doc, '下载 ZIP', 'button primary');
  const cancel = action(doc, '取消打包');
  const actions = element(doc, 'div', 'actions'); actions.append(start, cancel);
  const progress = element(doc, 'progress'); progress.setAttribute('aria-label', '打包进度');
  const status = notice(doc);
  const details = element(doc, 'details', 'batch-failures');
  const summary = element(doc, 'summary', '', '未能导出的对话');
  const reasons = element(doc, 'ul');
  const moreReasons = action(doc, '显示更多失败记录');
  details.append(summary, reasons, moreReasons);
  output.append(actions, progress, status, details);
  list.hidden = output.hidden = progress.hidden = details.hidden = true;
  let active = false;
  let shown = pageSize;
  let previousFilter = '';
  let accountVersion = picker.accountVersion;
  let failures: readonly BatchFailure[] = [];
  let running: AbortController | undefined;
  const selected = new Set<string>();

  function buttons() {
    count.textContent = '已选 ' + selected.size + ' 个对话';
    all.disabled = !!running || picker.loading || !picker.choices.size || selected.size === picker.choices.size;
    clear.disabled = !!running || !selected.size;
    start.disabled = !!running || !selected.size || !data.history;
    prior.disabled = more.disabled = !!running;
    cancel.hidden = !running;
    picker.setLocked(!!running);
    format.disabled = mode.disabled = !!running;
    for (const input of rows.querySelectorAll('input')) {
      input.disabled = !!running;
      input.checked = selected.has(input.value);
    }
  }

  function render(verifiedId?: string) {
    if (!active) return;
    if (verifiedId) selected.add(verifiedId);
    if (previousFilter !== picker.filter) { shown = pageSize; previousFilter = picker.filter; }
    // Filtered-out choices stay selected. A completed catalog refresh can actually remove a choice.
    let removed = 0;
    if ((!picker.loading || accountVersion !== picker.accountVersion) && !running) {
      for (const id of selected) if (!picker.choices.has(id)) { selected.delete(id); removed++; }
    }
    accountVersion = picker.accountVersion;
    if (removed) report(selectionStatus, '最新目录中缺少 ' + removed + ' 个已选对话，已移出选择。');
    priorField.hidden = !Array.from(picker.choices.values()).some(row => row.hasAccount && row.hasArchive);
    scope.textContent = !data.history ? '完整对话来源不可用。' :
      picker.loading ? '目录仍在读取。可以先勾选对话，读取完成后可全选。' :
      (picker.incomplete ? '部分目录读取失败。全选仅涵盖本次找到的 ' : '全选涵盖已列出的全部 ') +
        picker.choices.size + ' 个对话，包括搜索隐藏的对话。';
    const fragment = doc.createDocumentFragment();
    for (const row of picker.matches.slice(0, shown)) {
      const label = element(doc, 'label', 'batch-choice');
      const input = element(doc, 'input'); input.type = 'checkbox'; input.value = row.id;
      input.setAttribute('aria-label', '选择对话 ' + row.id);
      input.setAttribute('aria-description', (row.title ?? row.id) + '，' + row.sources);
      const words = element(doc, 'span', 'field-text');
      words.append(element(doc, 'span', 'field-label', row.title || row.id),
        element(doc, 'small', '', (row.title ? row.id + ' · ' : '') + row.sources));
      label.append(input, words); fragment.append(label);
    }
    const focused = doc.activeElement instanceof HTMLInputElement && rows.contains(doc.activeElement) ? doc.activeElement.value : '';
    rows.replaceChildren(fragment);
    if (focused) [...rows.querySelectorAll('input')].find(row => row.value === focused)?.focus({ preventScroll: true });
    empty.hidden = !!picker.matches.length || picker.loading;
    more.hidden = shown >= picker.matches.length;
    buttons();
  }

  rows.addEventListener('change', event => {
    if (!(event.target instanceof HTMLInputElement) || running) return;
    const { value, checked } = event.target;
    if (checked && picker.choices.has(value)) selected.add(value);
    else selected.delete(value);
    report(selectionStatus, '');
    buttons();
  });
  all.onclick = () => {
    if (all.disabled) return;
    for (const id of picker.choices.keys()) selected.add(id);
    report(selectionStatus, ''); buttons();
  };
  clear.onclick = () => { if (!running) { selected.clear(); report(selectionStatus, ''); buttons(); } };
  more.onclick = () => {
    const next = picker.matches[shown]?.id;
    shown += pageSize; render();
    if (next) [...rows.querySelectorAll('input')].find(row => row.value === next)?.focus();
  };

  function clearFailureDetails() {
    failures = [];
    reasons.replaceChildren();
    details.open = false;
    details.hidden = true;
  }
  function appendReasons() {
    const offset = reasons.childElementCount;
    for (const failure of failures.slice(offset, offset + pageSize)) {
      const li = element(doc, 'li');
      const name = failure.title ? failure.title + ' · ' + failure.conversationId : failure.conversationId;
      li.append(element(doc, 'strong', '', name), element(doc, 'p', '', failure.reason));
      reasons.append(li);
    }
    moreReasons.hidden = reasons.childElementCount >= failures.length;
  }
  details.ontoggle = () => { if (details.open && !reasons.childElementCount) appendReasons(); };
  moreReasons.onclick = appendReasons;

  function stop() {
    if (!running) return;
    running.abort(); running = undefined;
    report(status, '已取消打包。');
    if (active && !signal.aborted) render(); else buttons();
  }
  cancel.onclick = stop;
  signal.addEventListener('abort', stop, { once: true });
  start.onclick = async () => {
    if (start.disabled || signal.aborted) return;
    const targets: BatchTarget[] = [];
    for (const id of selected) {
      const row = picker.choices.get(id);
      if (row) targets.push({ conversationId: id, title: row.title,
        source: row.hasArchive && (!row.hasAccount || prior.value === 'archive') ? 'archive' : 'account' });
    }
    if (!targets.length) return;
    const controller = running = new AbortController();
    clearFailureDetails();
    progress.max = targets.length; progress.value = 0; progress.hidden = false;
    report(status, '正在准备 ' + targets.length + ' 个完整对话…');
    buttons();
    try {
      const history = data.history!;
      const result = await buildHistoryZip({ getIndex: (id, s) => data.getIndex(id, s),
        history: { list: s => history.list(s), read: picker.readHistory } }, targets, format.value as ExportFormat, controller.signal, item => {
        if (controller.signal.aborted) return;
        progress.max = item.total; progress.value = item.completed;
        report(status, '已完成 ' + item.completed + ' / ' + item.total + '，成功 ' + item.succeeded + '，失败 ' + item.failed +
          (item.currentTitle ? '。' + item.currentTitle : '。'));
      });
      if (controller.signal.aborted) return;
      if (!result.ok) { report(status, result.error.message, true); return; }
      const { blob, succeeded } = result.value;
      failures = result.value.failures;
      progress.value = succeeded + failures.length;
      details.hidden = !failures.length;
      if (!blob || !succeeded) { report(status, '未生成 ZIP。成功 ' + succeeded + ' 个，失败 ' + failures.length + ' 个。', true); return; }
      downloadBlob(doc, blob, 'TurnMap-conversations-' + new Date().toISOString().slice(0, 10) + '.zip');
      report(status, 'ZIP 已生成。成功 ' + succeeded + ' 个，失败 ' + failures.length + ' 个。');
    } catch {
      if (!controller.signal.aborted) report(status, '无法生成 ZIP 文件，请重试。', true);
    } finally {
      if (running === controller) { running = undefined; render(); }
    }
  };
  return { list, output, render, setActive(enabled: boolean) {
    active = enabled; list.hidden = output.hidden = !enabled;
    if (!enabled) stop();
    else render();
  } };
}
