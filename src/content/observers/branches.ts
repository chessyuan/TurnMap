import type { ConversationSnapshot, MessageRole } from '../../shared';
import { conversationRoot } from '../adapters/chatgpt/page';
import type { RenderedMessage } from '../adapters/chatgpt/turns';

type Switch = NonNullable<ConversationSnapshot['branchSwitch']>;
const shellSelector = '[data-turn-key],[data-turn-id-container],article,section[data-turn],[data-testid^="conversation-turn-"]';
const roleSelector = '[data-message-author-role],[data-chatgpt-search-unit-key],[data-content-search-unit-key],[data-turn]';
const prose = '.markdown,pre,[data-response-body],[data-user-message-bubble="true"]';

interface Slot {
  id: string;
  role: MessageRole;
  node: Element;
  shell: Element;
  position: RenderedMessage['position'];
  predecessor?: string | null;
  previousVisible?: string;
}

interface Intent {
  target: Slot;
  previousIds: Set<string>;
  mounts: { parent: Element; before: Element | null }[];
  version: boolean;
  checked?: boolean;
  editing: boolean;
  expires: number;
}

interface AnswerSlot { id: string; unit: string | null }

type Families = Map<string, Set<string>>;
const confirmed = new WeakMap<Element, { conversation: string; families: Families }>();

function rememberSiblings(families: Families, from: string, to: string) {
  const family = families.get(from) ?? new Set([from]);
  const other = families.get(to);
  if (other === family) return;
  for (const id of other ?? [to]) {
    family.add(id);
    families.set(id, family);
  }
  families.set(from, family);
}

/** Keep evidence from before React removes an editor or a selected version's body. */
export class BranchTracker {
  private rows: Slot[] = [];
  private first: Slot | undefined;
  private intent?: Intent;
  private answers = new Map<string, AnswerSlot>();
  branchCheck?: NonNullable<ConversationSnapshot['branchCheck']>;

  listen(doc: Document) {
    const clear = () => { delete this.intent; };
    const click = (event: Event) => {
      const el = event.target as Element | null;
      const button = el?.closest?.('button,[role="button"],[role="menuitem"]');
      if (!button || button.closest(prose) || button.matches(':disabled,[aria-disabled="true"]')) return;
      const labels = ['aria-label', 'title', 'data-testid'].map(attr => button.getAttribute(attr) ?? '');
      labels.push(button.textContent?.trim() ?? '');
      const any = (re: RegExp) => labels.some(label => re.test(label));
      const shell = button.closest(shellSelector);
      if (this.intent?.editing && shell && this.inTargetShell(this.intent, shell)) {
        if (any(/^(?:cancel|back|取消|返回)$/iu)) { clear(); return; }
        if (any(/^(?:save(?: changes| (?:&|and) submit)?|submit|send|保存(?:并提交|更改)?|提交|发送)$/iu)) {
          this.intent.editing = false;
          this.intent.expires = Date.now() + 30_000;
          return;
        }
      }
      if (!shell) return;
      const edit = any(/^(?:edit (?:message|prompt)|edit-(?:turn|message)-action-button|编辑(?:消息|提问|提示词))$/iu);
      const retry = any(/^(?:regenerate(?: (?:answer|response))?|retry|try again|regenerate-turn-action-button|重新生成(?:回复|回答)?|重试)$/iu);
      const version = any(/^(?:(?:previous|next) (?:version|response|answer|message|revision)|(?:上|下)(?:一个|一条|一版|一个版本|一個|則)(?:版本|回答|回复|消息)?|(?:previous|next)-(?:response|version|turn)(?:-action-button)?)$/iu)
        || any(/^(previous|next|上一个|下一个)$/iu) && /\d+\s*\/\s*\d+/u.test(button.parentElement?.textContent ?? '');
      if (!edit && !retry && !version) return;
      const local = this.rows.filter(row => row.shell === shell || shell.contains(row.node));
      const marker = button.closest(roleSelector);
      let scope = local.filter(row => row.node.contains(button) || marker && marker.contains(row.node));
      if (edit || retry) scope = local.filter(row => row.role === (edit ? 'user' : 'assistant'));
      else if (local.length === 1) scope = local;
      else if (scope.length !== 1 && any(/(?:response|answer|回复|回答)/iu)) scope = local.filter(row => row.role === 'assistant');
      else if (!scope.length) scope = local;
      if (scope.length !== 1) return;
      const root = conversationRoot(doc);
      const mounts: Intent['mounts'] = [];
      for (let el: Element | null = shell; el?.parentElement && root?.contains(el) && el !== root; el = el.parentElement) {
        mounts.push({ parent: el.parentElement, before: el.previousElementSibling });
      }
      this.intent = { target: scope[0]!, mounts, version, previousIds: new Set(this.rows.map(row => row.id)),
        editing: edit, expires: edit ? Infinity : Date.now() + 30_000 };
    };
    const submit = (event: Event) => {
      const shell = (event.target as Element | null)?.closest?.(shellSelector);
      if (this.intent?.editing && shell && this.inTargetShell(this.intent, shell)) {
        this.intent.editing = false;
        this.intent.expires = Date.now() + 30_000;
      }
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') clear(); };
    doc.addEventListener('click', click, true);
    doc.addEventListener('submit', submit, true);
    doc.addEventListener('keydown', key, true);
    doc.addEventListener('wheel', clear, { capture: true, passive: true });
    doc.addEventListener('touchmove', clear, { capture: true, passive: true });
    return () => {
      doc.removeEventListener('click', click, true);
      doc.removeEventListener('submit', submit, true);
      doc.removeEventListener('keydown', key, true);
      doc.removeEventListener('wheel', clear, true);
      doc.removeEventListener('touchmove', clear, true);
    };
  }

  get awaitingTarget() {
    return !!this.intent && !this.intent.editing && this.intent.expires >= Date.now();
  }

  private inTargetShell(intent: Intent, shell: Element) {
    if (intent.target.shell.isConnected) return intent.target.shell === shell;
    const mount = intent.mounts.find(slot => slot.parent.isConnected);
    if (!mount?.parent.contains(shell)) return false;
    let child: Element | null = shell;
    while (child && child.parentElement !== mount.parent) child = child.parentElement;
    return !!child && child.previousElementSibling === mount.before;
  }

  inspect(rendered: RenderedMessage[], atStart: boolean, root: Element): Switch | undefined {
    delete this.branchCheck;
    const rows: Slot[] = rendered.map(row => {
      const shell = row.element.closest(shellSelector) ?? row.element;
      return { id: row.message.messageId, role: row.message.role, node: row.element, shell, position: row.position };
    });
    if (!rows.length) return;
    const conversation = rendered[0]!.message.conversationId;
    const prior = confirmed.get(root);
    const families = prior?.conversation === conversation ? prior.families : new Map<string, Set<string>>();
    if (prior?.families !== families) confirmed.set(root, { conversation, families });
    const previous = new Map(this.rows.map(row => [row.id, row]));
    const visible = new Set(rows.map(row => row.id));
    const answers = new Map<string, AnswerSlot>();
    const grouped = new Map<string | Element, Slot[]>();
    for (const row of rows) {
      const key = row.shell.getAttribute('data-turn-key') || row.shell;
      const group = grouped.get(key);
      if (group) group.push(row);
      else grouped.set(key, [row]);
    }
    for (const [key, group] of grouped) {
      const [q, a] = group;
      if (group.length !== 2 || q?.role !== 'user' || a?.role !== 'assistant' ||
        q.shell !== a.shell && key !== q.id && key !== 'turn-' + q.id) continue;
      const marker = a.node.closest('[data-chatgpt-search-unit-key],[data-content-search-unit-key]');
      answers.set(q.id, { id: a.id, unit: marker?.getAttribute('data-chatgpt-search-unit-key') ??
        marker?.getAttribute('data-content-search-unit-key') ?? null });
    }
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!, before = rows[i - 1];
      if (before) row.previousVisible = before.id;
      if (i === 0 && atStart) row.predecessor = null;
      else if (before && (before.position && row.position && before.position.list === row.position.list &&
        before.position.index + 1 === row.position.index || answers.get(before.id)?.id === row.id)) row.predecessor = before.id;
    }
    let change: Switch | undefined;
    const declare = (old: string, row: Slot, predecessor: string | null | undefined) => {
      const requested = this.intent && !this.intent.editing && old === this.intent.target.id && !this.intent.previousIds.has(row.id);
      if (old === row.id || visible.has(old) || previous.has(row.id) && !requested) return;
      // An edit can briefly retain the user ID while the site installs its new answer. The confirmed answer
      // slot can change first. Preserve the original edit witness until the replacement user ID is mounted.
      if (this.intent && !this.intent.editing && old !== this.intent.target.id && (row.predecessor !== this.intent.target.id ||
          this.answers.get(this.intent.target.id)?.id !== old)) return;
      change = { previousMessageId: old, nextMessageId: row.id,
        ...(predecessor !== undefined ? { predecessorId: predecessor } : {}) };
      rememberSiblings(families, old, row.id);
    };
    if (this.intent && Date.now() > this.intent.expires) delete this.intent;
    const intent = this.intent;
    if (intent && !intent.editing && !visible.has(intent.target.id)) {
      const target = intent.target;
      const options = rows.filter(row => row.role === target.role && !intent.previousIds.has(row.id));
      const anchored = options.filter(row => target.previousVisible && row.previousVisible === target.previousVisible);
      const siblings = intent.version ? options.filter(row => families.get(target.id)?.has(row.id)) : [];
      // Virtualizers reuse first/last mounting slots when a longer version scrolls into view.
      // That position alone cannot identify the previously unseen sibling of a version-control target.
      const candidates = siblings.length ? siblings : anchored.length || intent.version ? anchored :
        options.filter(row => this.inTargetShell(intent, row.shell));
      if (candidates.length === 1) {
        const next = candidates[0]!;
        declare(target.id, next, next.predecessor === target.predecessor ? target.predecessor : undefined);
      }
    }
    // A list whose shared identities changed positions is being renumbered. Its former slots cannot establish a fork.
    const moved = new Set<Element>();
    for (const row of rows) {
      const old = previous.get(row.id)?.position;
      if (old && row.position && old.list === row.position.list && old.index !== row.position.index) moved.add(old.list);
    }
    if (!change && atStart && this.first && this.first.role === rows[0]!.role &&
      (!rows[0]!.position || !moved.has(rows[0]!.position.list))) declare(this.first.id, rows[0]!, null);
    const slots = new Map<Element, Map<string, Slot>>();
    for (const old of this.rows) {
      if (!old.position || moved.has(old.position.list)) continue;
      const byIndex = slots.get(old.position.list) ?? new Map<string, Slot>();
      byIndex.set(old.role + old.position.index, old);
      slots.set(old.position.list, byIndex);
    }
    for (const row of rows) {
      if (change) break;
      const old = row.position && slots.get(row.position.list)?.get(row.role + row.position.index);
      if (old) declare(old.id, row, old.predecessor === row.predecessor ? row.predecessor : undefined);
      if (!change && row.predecessor && answers.get(row.predecessor)?.id === row.id) {
        const priorAnswer = this.answers.get(row.predecessor);
        if (priorAnswer && (priorAnswer.unit && priorAnswer.unit === answers.get(row.predecessor)?.unit ||
          intent && !intent.editing && intent.target.id === row.predecessor)) declare(priorAnswer.id, row, row.predecessor);
      }
    }
    if (change) {
      if (this.intent && !visible.has(this.intent.target.id)) delete this.intent;
      this.answers.clear();
    } else if (this.awaitingTarget && intent?.version && !intent.checked && !visible.has(intent.target.id) &&
      rows.some(row => row.role === intent.target.role && !intent.previousIds.has(row.id))) {
      // A version counter can recur on multiple questions. An unanchored click can request a site check only.
      this.branchCheck = { previousMessageId: intent.target.id };
      intent.checked = true;
    }
    if (atStart) this.first = rows[0];
    for (const [q, a] of answers) this.answers.set(q, a);
    this.rows = rows;
    return change;
  }
}
