import type { Bookmark, BookmarkUpdate, ConversationIndex, MessageRef, MessageRole, PanelServices } from '../../../shared';
import { button, element, roleLabel, type RunWrite } from '../panel/dom';
import { messageTarget, targetKey, type OutlineNode } from '../toc/outline';

const categories = ['重要结论', '最终方案', '待处理事项'];

export function savedTargets(index: ConversationIndex | null): readonly Bookmark[] {
  return index?.bookmarks ?? index?.items.flatMap(item => item.bookmark ? [item.bookmark] : []) ?? [];
}

export class BookmarksView {
  private filter = '';
  private draft: { original: Bookmark; note: string; tags: string[]; newTag: string } | null = null;

  constructor(private readonly doc: Document, private readonly repository: PanelServices['repository'],
    private readonly signal: AbortSignal, private readonly refresh: () => void, private readonly write: RunWrite) {}

  render(saved: readonly Bookmark[], nodes: ReadonlyMap<string, OutlineNode>, locate: (target: MessageRef) => void,
    headingJumps: boolean, busy: boolean, role?: MessageRole) {
    const doc = this.doc;
    const fragment = doc.createDocumentFragment();
    const tags = new Set([...categories, ...saved.flatMap(bookmark => bookmark.tags ?? [])]);
    if (this.filter && !tags.has(this.filter)) this.filter = '';
    if (this.draft && !saved.some(b => targetKey(b) === targetKey(this.draft!.original))) this.draft = null;
    const filter = element(doc, 'select');
    filter.setAttribute('aria-label', '按收藏标签筛选');
    filter.dataset.focus = 'bookmark-filter';
    for (const tag of ['', ...tags]) {
      const option = element(doc, 'option', '', tag || '全部收藏');
      option.value = tag;
      filter.append(option);
    }
    filter.value = this.filter;
    filter.onchange = () => { this.filter = filter.value; this.refresh(); };
    fragment.append(filter);
    const list = element(doc, 'ul');
    for (const bookmark of saved) {
      if (this.filter && !bookmark.tags?.includes(this.filter)) continue;
      const key = targetKey(bookmark);
      const node = nodes.get(key);
      if (role) {
        const source = node ?? nodes.get(targetKey({ conversationId: bookmark.conversationId, messageId: bookmark.messageId }));
        if (source?.role !== role) continue;
      }
      const label = node?.label ?? (bookmark.headingId ? '已收藏的标题' : '已收藏的消息');
      const li = element(doc, 'li', 'tm-topic');
      const row = element(doc, 'div', 'tm-row');
      const jump = button(doc, label, '定位到 ' + label, () => locate(bookmark), 'tm-jump');
      jump.dataset.focus = 'saved-jump' + key;
      jump.disabled = Boolean(bookmark.headingId && !headingJumps);
      const edit = button(doc, '编辑', '编辑收藏 ' + label, () => {
        this.draft = { original: bookmark, note: bookmark.note, tags: [...bookmark.tags ?? []], newTag: '' };
        this.refresh();
      });
      edit.dataset.focus = 'edit' + key;
      const remove = button(doc, '☆', '取消收藏 ' + label, () => this.write(() => this.repository.removeBookmark(messageTarget(bookmark), this.signal)), 'tm-icon');
      edit.disabled = remove.disabled = busy || Boolean(bookmark.headingId && !this.repository.putBookmarkDetails);
      remove.dataset.focus = 'remove' + key;
      row.append(jump, edit, remove);
      if (node) li.append(element(doc, 'span', 'tm-meta', roleLabel(node.role) + ' · 第 ' + node.ordinal + ' 条'));
      li.append(row);
      if (this.draft && targetKey(this.draft.original) === key) li.append(this.editor(this.draft, busy));
      else {
        if (bookmark.note) li.append(element(doc, 'div', 'tm-note', bookmark.note));
        if (bookmark.tags?.length) li.append(element(doc, 'div', 'tm-meta', bookmark.tags.join(' · ')));
      }
      list.append(li);
    }
    fragment.append(list);
    if (!list.childElementCount) {
      const message = role && saved.length ? '没有符合当前筛选的收藏。' : this.filter ? '此标签下尚无收藏。' : '还没有收藏。';
      fragment.append(element(doc, 'p', 'tm-empty', message));
    }
    return fragment;
  }

  private editor(draft: NonNullable<BookmarksView['draft']>, busy: boolean) {
    const doc = this.doc;
    const form = element(doc, 'form', 'tm-form');
    const noteLabel = element(doc, 'label', '', '备注');
    const note = element(doc, 'textarea');
    note.rows = 2;
    note.disabled = busy;
    note.value = draft.note;
    note.dataset.focus = 'bookmark-note';
    note.oninput = () => { draft.note = note.value; };
    noteLabel.append(note);
    form.append(noteLabel);
    if (this.repository.putBookmarkDetails) {
      const tagLabel = element(doc, 'label', '', '自定义标签');
      const input = element(doc, 'input');
      input.disabled = busy;
      input.value = draft.newTag;
      input.dataset.focus = 'bookmark-tags';
      const choices = element(doc, 'div', 'tm-actions');
      const custom = element(doc, 'div', 'tm-actions');
      const updateTags = () => {
        Array.from(choices.children).forEach((chip, i) => chip.setAttribute('aria-pressed', String(draft.tags.includes(categories[i]!))));
        custom.replaceChildren();
        for (const tag of draft.tags.filter(value => !categories.includes(value))) {
          const remove = button(doc, tag + ' ×', '移除标签 ' + tag, () => {
            draft.tags = draft.tags.filter(value => value !== tag); updateTags(); input.focus();
          });
          remove.disabled = busy;
          custom.append(remove);
        }
      };
      for (const category of categories) {
        const chip = button(doc, category, category, () => {
          if (draft.tags.includes(category)) draft.tags = draft.tags.filter(value => value !== category);
          else draft.tags.push(category);
          updateTags();
        });
        chip.disabled = busy;
        choices.append(chip);
      }
      const add = button(doc, '添加', '添加标签', () => {
        const tag = draft.newTag.trim();
        if (tag && !draft.tags.includes(tag)) draft.tags.push(tag);
        draft.newTag = input.value = '';
        add.disabled = true;
        updateTags();
        input.focus();
      });
      add.disabled = busy || !draft.newTag.trim();
      input.oninput = () => { draft.newTag = input.value; add.disabled = busy || !draft.newTag.trim(); };
      input.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add.click(); }
      };
      updateTags();
      const customInput = element(doc, 'div', 'tm-row');
      tagLabel.append(input);
      customInput.append(tagLabel, add);
      form.append(choices, custom, customInput);
    }
    const actions = element(doc, 'div', 'tm-actions');
    const submit = element(doc, 'button', '', '保存收藏');
    submit.type = 'submit';
    submit.disabled = busy;
    actions.append(submit, button(doc, '取消', '取消编辑收藏', () => { this.draft = null; this.refresh(); }));
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      if (busy) return;
      const tags = [...draft.tags];
      const pendingTag = draft.newTag.trim();
      if (pendingTag && !tags.includes(pendingTag)) tags.push(pendingTag);
      const tagsChanged = JSON.stringify(tags) !== JSON.stringify(draft.original.tags ?? []);
      const noteChanged = draft.note !== draft.original.note;
      if (!noteChanged && !tagsChanged) { this.draft = null; this.refresh(); return; }
      const patch: BookmarkUpdate = tagsChanged
        ? { tags, ...(noteChanged ? { note: draft.note } : {}) }
        : { note: draft.note };
      const target = messageTarget(draft.original);
      this.write(() => this.repository.putBookmarkDetails
        ? this.repository.putBookmarkDetails(target, patch, this.signal)
        : this.repository.putBookmark(target, draft.note, this.signal),
      () => { if (this.draft === draft) this.draft = null; });
    };
    return form;
  }
}
