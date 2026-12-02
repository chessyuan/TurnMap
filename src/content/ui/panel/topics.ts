import type { ConversationIndex, MessageRole, PanelServices, TopicGroup } from '../../../shared';
import { buildOutline, filterOutline, outlineList, type OutlineControls } from '../toc/outline';
import { button, element, type RunWrite } from './dom';

export class TopicsView {
  private readonly opened = new Set<string>();
  private readonly branches = new Map<string, Set<string>>();
  private renaming: { id: string; title: string } | null = null;

  constructor(private readonly doc: Document, private readonly repository: PanelServices['repository'],
    private readonly signal: AbortSignal, private readonly refresh: () => void, private readonly write: RunWrite) {}

  render(index: ConversationIndex | null, controls: OutlineControls, role?: MessageRole) {
    const doc = this.doc;
    const fragment = doc.createDocumentFragment();
    if (!index?.topics?.length) {
      const message = index && index.topics === undefined ? '当前索引尚未提供主题。' : '还没有主题。';
      fragment.append(element(doc, 'p', 'tm-empty', message));
      return fragment;
    }
    const topics = index.topics;
    const ordinals = new Map(index.items.map((item, i) => [item.messageId, i + 1]));
    for (const [i, topic] of topics.entries()) {
      const card = element(doc, 'section', 'tm-topic');
      card.setAttribute('aria-label', topic.title);
      const members = new Set(topic.messageIds);
      const numbers = [...members].map(id => ordinals.get(id)).filter((n): n is number => n !== undefined);
      const low = numbers.reduce((min, n) => Math.min(min, n), Infinity);
      const high = numbers.reduce((max, n) => Math.max(max, n), 0);
      const range = numbers.length ? ' · 第 ' + low + (low === high ? '' : '–' + high) + ' 条' : '';
      const row = element(doc, 'div', 'tm-row');
      const open = this.opened.has(topic.id);
      const toggle = button(doc, (open ? '▾ ' : '▸ ') + topic.title, (open ? '折叠主题 ' : '展开主题 ') + topic.title, () => {
        if (open) this.opened.delete(topic.id); else this.opened.add(topic.id);
        this.refresh();
      }, 'tm-jump');
      toggle.dataset.focus = 'topic' + topic.id;
      toggle.setAttribute('aria-expanded', String(open));
      row.append(toggle);
      if (this.repository.renameTopic) {
        const rename = button(doc, '改名', '修改主题名称 ' + topic.title, () => {
          this.renaming = { id: topic.id, title: topic.title };
          this.refresh();
        });
        rename.dataset.focus = 'rename' + topic.id;
        rename.disabled = controls.busy;
        row.append(rename);
      }
      if (this.repository.reorderTopics) {
        for (const delta of [-1, 1]) {
          const control = button(doc, delta < 0 ? '↑' : '↓', (delta < 0 ? '上移 ' : '下移 ') + topic.title, () => {
            const ids = topics.map(group => group.id);
            ids.splice(i, 1);
            ids.splice(i + delta, 0, topic.id);
            this.write(() => this.repository.reorderTopics!(index.conversationId, ids, index.revision, this.signal));
          }, 'tm-icon');
          control.disabled = controls.busy || i + delta < 0 || i + delta >= topics.length;
          control.dataset.focus = 'move' + delta + topic.id;
          row.append(control);
        }
      }
      card.append(row, element(doc, 'span', 'tm-meta', numbers.length + ' 条消息' + range));
      if (this.renaming?.id === topic.id) card.append(this.renameForm(topic, controls.busy));
      if (open) {
        let expanded = this.branches.get(topic.id);
        if (!expanded) this.branches.set(topic.id, expanded = new Set());
        const nodes = filterOutline(buildOutline(index.items, members).roots, '', role);
        if (nodes.length) card.append(outlineList(doc, nodes, {
          ...controls, isExpanded: node => expanded.has(node.key), toggle: node => {
            if (expanded.has(node.key)) expanded.delete(node.key); else expanded.add(node.key);
            this.refresh();
          },
        }));
        else card.append(element(doc, 'p', 'tm-empty', role && numbers.length
          ? '此主题没有符合当前筛选的消息。' : '此主题尚无已收录的消息。'));
      }
      fragment.append(card);
    }
    return fragment;
  }

  private renameForm(topic: TopicGroup, busy: boolean) {
    const draft = this.renaming!;
    const form = element(this.doc, 'form', 'tm-form');
    const label = element(this.doc, 'label', '', '主题名称');
    const name = element(this.doc, 'input');
    name.dataset.focus = 'topic-name';
    name.value = draft.title;
    name.required = true;
    name.disabled = busy;
    const save = element(this.doc, 'button', '', '保存名称');
    save.type = 'submit';
    save.disabled = busy || !draft.title.trim();
    name.oninput = () => { draft.title = name.value; save.disabled = busy || !name.value.trim(); };
    label.append(name);
    const actions = element(this.doc, 'div', 'tm-actions');
    actions.append(save, button(this.doc, '取消', '取消修改主题', () => { this.renaming = null; this.refresh(); }));
    form.append(label, actions);
    form.onsubmit = event => {
      event.preventDefault();
      const title = draft.title.trim();
      if (!title || busy) return;
      this.write(() => this.repository.renameTopic!(topic.conversationId, topic.id, title, this.signal),
        () => { if (this.renaming === draft) this.renaming = null; });
    };
    return form;
  }
}
