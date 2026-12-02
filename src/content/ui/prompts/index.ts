import type { FeatureDataService, PromptDraft, PromptTemplate } from '../../../shared';
import { action, element, field, notice, option, problem, report } from '../settings/controls';

type PromptLibrary = Pick<FeatureDataService, 'listProfileTemplates' | 'saveProfileTemplate' | 'removeProfileTemplate'>;

export function mountPrompts(root: HTMLElement, data: PromptLibrary, signal: AbortSignal) {
  const doc = root.ownerDocument;
  const toolbar = element(doc, 'div', 'toolbar');
  const search = element(doc, 'input');
  search.type = 'search';
  search.placeholder = '搜索标题、正文或分类';
  search.setAttribute('aria-label', '搜索提示词');
  const categories = element(doc, 'select');
  categories.setAttribute('aria-label', '筛选分类');
  const create = action(doc, '新建提示词', 'button primary');
  toolbar.append(search, categories, create);
  const editor = element(doc, 'div');
  const status = notice(doc);
  const list = element(doc, 'div', 'prompt-list');
  const refresh = action(doc, '重新读取提示词');
  refresh.hidden = true;
  let templates: readonly PromptTemplate[] = [];
  let activeEditor: string | null = null;
  let removal: PromptTemplate | undefined;
  let loaded = false;
  let writing = false;
  let pendingRead = 0;

  function updateCategories() {
    const previous = categories.value;
    const names = new Set(templates.map(item => item.category?.trim() || ''));
    categories.replaceChildren(option(doc, 'all', '全部分类'));
    if (names.delete('')) categories.append(option(doc, 'none', '未分类'));
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      categories.append(option(doc, 'named/' + name, name));
    }
    categories.value = [...categories.options].some(item => item.value === previous) ? previous : 'all';
  }

  async function load() {
    const revision = ++pendingRead;
    try {
      const result = await data.listProfileTemplates(signal);
      if (signal.aborted || revision !== pendingRead) return;
      if (!result.ok) { report(status, problem(result.error), true); refresh.hidden = false; return; }
      templates = result.value;
      loaded = true;
      refresh.hidden = true;
      updateCategories();
      renderList();
    } catch {
      if (!signal.aborted && revision === pendingRead) {
        report(status, '无法读取提示词，请重试。', true);
        refresh.hidden = false;
      }
    }
  }

  function clearEditor() {
    activeEditor = null;
    editor.replaceChildren();
    create.disabled = false;
  }

  function edit(template?: PromptTemplate) {
    removal = undefined;
    const id = template?.id ?? crypto.randomUUID();
    activeEditor = id;
    create.disabled = true;
    const form = element(doc, 'form', 'group editor');
    form.setAttribute('aria-label', template ? '编辑提示词' : '新建提示词');
    const title = element(doc, 'input');
    title.required = true;
    title.value = template?.title ?? '';
    const category = element(doc, 'input');
    category.value = template?.category ?? '';
    category.placeholder = '未分类';
    const known = element(doc, 'datalist');
    known.id = 'prompt-categories';
    for (const name of new Set(templates.map(item => item.category).filter((item): item is string => !!item))) {
      known.append(option(doc, name, name));
    }
    category.setAttribute('list', known.id);
    const body = element(doc, 'textarea');
    body.required = true;
    body.rows = 6;
    body.value = template?.body ?? '';
    const save = action(doc, '保存提示词', 'button primary');
    save.type = 'submit';
    const cancel = action(doc, '取消编辑');
    cancel.onclick = () => { clearEditor(); renderList(); create.focus(); };
    const actions = element(doc, 'div', 'actions');
    actions.append(save, cancel);
    const conflict = element(doc, 'div', 'actions');
    const editorNotice = notice(doc);
    form.append(element(doc, 'h2', '', template ? '编辑提示词' : '新建提示词'),
      field(doc, '标题', title), field(doc, '分类', category), known, field(doc, '正文', body), actions, editorNotice, conflict);
    editor.replaceChildren(form);
    renderList();
    title.focus();

    async function commit(asCopy = false) {
      if (writing || signal.aborted || activeEditor !== id) return;
      if (!title.value.trim() || !body.value.trim()) { report(editorNotice, '请输入标题和正文。', true); return; }
      const draft: PromptDraft = {
        id: asCopy ? crypto.randomUUID() : id, title: title.value.trim(), body: body.value, category: category.value.trim(),
        expectedUpdatedAt: asCopy ? null : template?.updatedAt ?? null,
      };
      writing = true;
      for (const control of [title, category, body, save, cancel]) control.disabled = true;
      for (const control of conflict.querySelectorAll('button')) control.disabled = true;
      try {
        const result = await data.saveProfileTemplate(draft, signal);
        if (signal.aborted) return;
        if (result.ok) {
          clearEditor();
          report(status, '提示词已保存。');
          await load();
          create.focus();
          return;
        }
        report(editorNotice, problem(result.error), true);
        if (result.error.code === 'ORDER_CONFLICT' || result.error.code === 'NOT_FOUND') {
          await load();
          if (signal.aborted) return;
          const current = templates.find(item => item.id === id);
          const copy = action(doc, '将草稿另存为新提示词');
          copy.onclick = () => { void commit(true); };
          conflict.replaceChildren(copy);
          if (current) {
            const reload = action(doc, '放弃草稿，载入最新版本');
            reload.onclick = () => edit(current);
            conflict.append(reload);
          }
        }
      } catch {
        if (!signal.aborted) report(editorNotice, '无法保存提示词，请重试。', true);
      } finally {
        writing = false;
        for (const control of [title, category, body, save, cancel, ...conflict.querySelectorAll('button')]) control.disabled = false;
        if (!signal.aborted && !activeEditor) renderList();
      }
    }
    form.onsubmit = event => { event.preventDefault(); void commit(); };
  }

  async function copyBody(template: PromptTemplate) {
    try {
      await doc.defaultView!.navigator.clipboard.writeText(template.body);
      if (!signal.aborted) report(status, '已复制提示词正文。');
    } catch {
      if (signal.aborted) return;
      // Preserve the text and selection for a manual copy when the browser denies Clipboard access.
      const text = element(doc, 'textarea', 'copy-text');
      text.value = template.body;
      text.readOnly = true;
      text.setAttribute('aria-label', '待复制的提示词正文');
      status.replaceChildren(doc.createTextNode('浏览器未允许复制，请在下方使用系统复制快捷键。'), text);
      text.focus();
      text.select();
    }
  }

  async function remove(template: PromptTemplate) {
    if (writing || signal.aborted || removal?.id !== template.id) return;
    writing = true;
    renderList();
    try {
      const result = await data.removeProfileTemplate(template.id, template.updatedAt, signal);
      if (signal.aborted) return;
      removal = undefined;
      report(status, result.ok ? '提示词已删除。' : problem(result.error), !result.ok);
      await load();
    } catch {
      if (!signal.aborted) report(status, '无法删除提示词，请重试。', true);
    } finally {
      writing = false;
      if (!signal.aborted) { renderList(); create.focus(); }
    }
  }

  function renderList() {
    list.replaceChildren();
    const needle = search.value.trim().toLocaleLowerCase();
    const visible = templates.filter(item => {
      const name = item.category?.trim() || '';
      const category = categories.value;
      return (category === 'all' || category === (name ? 'named/' + name : 'none')) &&
        (!needle || [item.title, item.body, name].some(value => value.toLocaleLowerCase().includes(needle)));
    }).sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    if (!visible.length) {
      list.append(element(doc, 'p', 'empty', !loaded ? '正在读取提示词…' :
        !templates.length ? '尚未保存提示词。' : '没有匹配的提示词。'));
      return;
    }
    for (const item of visible) {
      const card = element(doc, 'article', 'prompt-card');
      card.setAttribute('aria-label', item.title);
      const heading = element(doc, 'div', 'card-head');
      heading.append(element(doc, 'h2', '', item.title), element(doc, 'span', 'category', item.category?.trim() || '未分类'));
      const actions = element(doc, 'div', 'actions');
      const copy = action(doc, '复制');
      const change = action(doc, '编辑');
      const discard = action(doc, '删除', 'button quiet-danger');
      change.disabled = discard.disabled = activeEditor !== null || writing;
      copy.onclick = () => { void copyBody(item); };
      change.onclick = () => edit(item);
      discard.onclick = () => { removal = item; renderList(); list.querySelector<HTMLButtonElement>('[data-cancel]')?.focus(); };
      actions.append(copy, change, discard);
      card.append(heading, element(doc, 'p', 'prompt-excerpt', item.body), actions);
      if (removal?.id === item.id) {
        const target = removal;
        const confirmation = element(doc, 'div', 'confirm');
        const confirm = action(doc, '确认删除', 'button danger');
        const cancel = action(doc, '取消删除');
        cancel.dataset.cancel = '';
        cancel.disabled = confirm.disabled = writing;
        confirm.onclick = () => { void remove(target); };
        cancel.onclick = () => { removal = undefined; renderList(); create.focus(); };
        confirmation.append(element(doc, 'p', '', '删除“' + target.title + '”？'), confirm, cancel);
        card.append(confirmation);
      }
      list.append(card);
    }
  }
  const refilter = () => { removal = undefined; renderList(); };
  search.addEventListener('input', refilter);
  categories.addEventListener('change', refilter);
  create.onclick = () => edit();
  refresh.onclick = () => { void load(); };
  doc.defaultView?.addEventListener('focus', () => { void load(); }, { signal });
  root.append(toolbar, editor, status, refresh, list);
  renderList();
  void load();
}
