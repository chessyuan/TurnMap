import type { DirectoryPage } from '../content/adapters/chatgpt/turn-directory';
import { accessDenied, readDirectoryPage } from '../content/adapters/chatgpt/account-history';
import type { ChatGPTAdapter, ConversationIndex, ConversationSnapshot, MessageRepository, Result } from '../shared';
import { failure } from './protocol';

type ReadPage = typeof readDirectoryPage;
type Proof = NonNullable<ConversationSnapshot['branchSwitch']>;

/** Share the rail's latest head request without taking ownership of its cancellation. */
export function branchPages(id: string, batch: () => number) {
  let latest: { page: Promise<Result<DirectoryPage>>; signal: AbortSignal } | undefined;
  const read: ReadPage = (conversation, before, size, owner, signal) => {
    const page = readDirectoryPage(conversation, before, size, owner, signal);
    if (before === null) latest = { page, signal };
    return page;
  };
  function head(signal: AbortSignal, refresh: boolean): Promise<Result<DirectoryPage>> {
    if (refresh || !latest || latest.signal.aborted) return read(id, null, batch(), null, signal);
    const { page } = latest;
    return new Promise(resolve => {
      const end = () => resolve(failure('ABORTED', 'Branch verification cancelled.'));
      if (signal.aborted) { end(); return; }
      signal.addEventListener('abort', end, { once: true });
      void page.then(resolve, () => resolve(failure('UNAVAILABLE', 'Branch directory unavailable.')))
        .finally(() => signal.removeEventListener('abort', end));
    });
  }
  return { read, head };
}

// Only an initial site page and contiguous cursor pages from that same tip can prove an entire branch.
async function completePath(id: string, head: DirectoryPage, read: ReadPage, signal: AbortSignal) {
  if (!head.publicMessageIds) return;
  const chunks = [head.publicMessageIds];
  const known = new Set(chunks[0]);
  const used = new Set<string>();
  let before = head.before;
  while (before !== null) {
    if (signal.aborted || used.has(before) || !head.tip) return;
    used.add(before);
    const result = await read(id, before, 100, head.owner, signal);
    if (!result.ok || result.value.tip !== head.tip || result.value.owner !== head.owner) return;
    const rows = result.value.publicMessageIds;
    if (!rows) return;
    const overlap = rows.findIndex(key => known.has(key));
    if (overlap >= 0 && rows.slice(overlap).some((key, i) => key !== chunks.at(-1)?.[i])) return;
    const older = overlap < 0 ? rows : rows.slice(0, overlap);
    if (!older.length && rows.length) return;
    chunks.push(older);
    for (const key of older) known.add(key);
    before = result.value.before;
  }
  if (used.size) {
    const check = await read(id, null, 1, null, signal);
    if (!check.ok || check.value.tip !== head.tip || check.value.owner !== head.owner ||
        !check.value.publicMessageIds || check.value.publicMessageIds.at(-1) !== head.publicMessageIds.at(-1)) return;
  }
  return chunks.reverse().flat();
}

function repairEvidence(index: ConversationIndex | null, path: string[], snapshot: ConversationSnapshot,
  selectedFrom?: string): Proof | undefined {
  const positions = new Map(path.map((key, i) => [key, i]));
  if (positions.size !== path.length || (selectedFrom && positions.has(selectedFrom))) return;
  const items = index?.items ?? [];
  const cut = items.findIndex(m => !positions.has(m.messageId));
  const retired = selectedFrom ?? items[cut]?.messageId;
  if (!retired) return;
  const parent = items[cut - 1]?.messageId;
  const after = parent === undefined ? 0 : positions.get(parent)! + 1;
  // A second tab may be viewing another branch of the same conversation.
  // Confirm the order of every mounted ID and require a witness beyond the fork.
  let previous = -1;
  let next: string | undefined;
  for (const m of snapshot.messages) {
    const position = positions.get(m.messageId);
    if (position === undefined || position <= previous) return;
    if (position >= after) next ??= m.messageId;
    previous = position;
  }
  if (!next) return;
  return { previousMessageId: retired, nextMessageId: next, verifiedPath: path };
}

interface CaptureInputs {
  repository: Pick<MessageRepository, 'applySnapshot' | 'getIndex'>;
  adapter: Pick<ChatGPTAdapter, 'observe'>;
  observe(snapshot: ConversationSnapshot): void;
  head(signal: AbortSignal, refresh: boolean): Promise<Result<DirectoryPage>>;
  read: ReadPage;
}

/** Live writes keep flowing while a conflicting older cache is checked against the site. */
export function branchCapture({ repository, adapter, observe, head, read }: CaptureInputs): MessageRepository['applySnapshot'] {
  let first = true;
  let checked: DirectoryPage | undefined;
  let selection: { from: string; until: number; retries: number; windowIds?: string[] } | undefined;
  let pending: { window: ConversationSnapshot; controller: AbortController } | undefined;
  const sameIds = (a: ConversationSnapshot, b: ConversationSnapshot) => a.messages.length === b.messages.length &&
    a.messages.every((m, i) => m.messageId === b.messages[i]!.messageId);
  async function recover(snapshot: ConversationSnapshot, index: ConversationIndex | null, initial: boolean,
    signal: AbortSignal, selectedFrom?: string) {
    const id = snapshot.metadata.conversationId;
    let fresh = !!snapshot.branchSwitch || !!selectedFrom;
    let latest = await head(signal, fresh);
    if (signal.aborted) return;
    if (!latest.ok) {
      if (selectedFrom && latest.error.code === 'UNAVAILABLE' && !accessDenied(latest.error)) return 'lagging';
      return;
    }
    if (!latest.value.publicMessageIds) return;
    const mounted = snapshot.messages;
    let ids = new Set(latest.value.publicMessageIds);
    const first = mounted.findIndex(m => ids.has(m.messageId));
    // A virtual window can extend past the start of the latest page without changing branches.
    const crossesStart = latest.value.before !== null && first > 0 &&
      mounted[first]!.messageId === latest.value.publicMessageIds[0] && mounted.slice(first).every(m => ids.has(m.messageId));
    if (!initial && !fresh && !crossesStart && first >= 0 && mounted.some(m => !ids.has(m.messageId))) {
      // An unlabelled edit can disagree with the cached page while sharing an earlier message.
      latest = await head(signal, true);
      if (!latest.ok || signal.aborted || !latest.value.publicMessageIds) return;
      fresh = true;
      ids = new Set(latest.value.publicMessageIds);
    }
    if (checked === latest.value) return;
    if (selectedFrom && ids.has(selectedFrom)) return 'lagging';
    if (!selectedFrom && index && latest.value.before !== null) {
      const shared = index.items.findIndex(m => ids.has(m.messageId));
      if (shared >= 0 && index.items.slice(shared).every(m => ids.has(m.messageId))) return;
      if (!initial && !fresh && !mounted.some(m => ids.has(m.messageId))) return;
    }
    const path = await completePath(id, latest.value, read, signal);
    if (!path || signal.aborted) return;
    if (selectedFrom && path.includes(selectedFrom)) return 'lagging';
    const evidence = repairEvidence(index, path, snapshot, selectedFrom);
    if (!evidence) return;
    if (!fresh && latest.value.before === null) {
      // A cached page can belong to an earlier selection in another tab.
      const current = await head(signal, true);
      if (!current.ok || signal.aborted || current.value.before !== null || current.value.tip !== latest.value.tip ||
          current.value.owner !== latest.value.owner || current.value.publicMessageIds?.length !== path.length ||
          !current.value.publicMessageIds.every((key, i) => key === path[i])) return;
    }
    for await (const current of adapter.observe(id, signal)) {
      if (!current.ok || signal.aborted || !sameIds(current.value, snapshot)) return;
      const repaired = await repository.applySnapshot({ ...current.value, branchSwitch: evidence,
        observedAt: snapshot.observedAt, placement: { kind: 'overlap' } }, signal);
      if (repaired.ok && !signal.aborted) {
        checked = latest.value;
        if (selectedFrom === selection?.from) selection = undefined;
        if (selectedFrom || (!initial && !snapshot.branchSwitch)) observe({ ...current.value, branchSwitch: evidence });
      }
      return;
    }
  }
  return async (snapshot, signal) => {
    if (snapshot.branchCheck) selection = { from: snapshot.branchCheck.previousMessageId, until: Date.now() + 30_000, retries: 0 };
    else if (selection && (snapshot.branchSwitch || Date.now() > selection.until || snapshot.messages.some(m => m.messageId === selection?.from))) {
      selection = undefined;
    }
    if (pending && (snapshot.branchSwitch || snapshot.branchCheck || !sameIds(snapshot, pending.window))) {
      pending.controller.abort();
      pending = undefined;
    }
    observe(snapshot);
    const id = snapshot.metadata.conversationId;
    const initial = first && snapshot.messages.length > 0;
    if (initial) first = false;
    const prior = initial ? await repository.getIndex(id, signal) : undefined;
    const intent = selection;
    // A control click can replace every mounted node. Do not guess a splice before verifying the active site path.
    const write = intent ? failure('ORDER_CONFLICT', 'Checking the selected message version.') : await repository.applySnapshot(snapshot, signal);
    const conflict = !write.ok && write.error.code === 'ORDER_CONFLICT';
    if (signal?.aborted || !snapshot.messages.length || pending || (!write.ok && !conflict)) return write;
    if (!conflict && (!initial || !prior?.ok || !prior.value?.messageCount || snapshot.branchSwitch)) return write;
    if (intent?.windowIds?.length === snapshot.messages.length &&
        intent.windowIds.every((key, i) => key === snapshot.messages[i]!.messageId)) return write;
    const stored = prior ?? await repository.getIndex(id, signal);
    if (!stored.ok || (!intent && !stored.value?.items.length) || signal?.aborted) return write;
    const request = { window: snapshot, controller: new AbortController() };
    if (intent) intent.windowIds = snapshot.messages.map(m => m.messageId);
    pending = request;
    const signals = [request.controller.signal, AbortSignal.timeout(120_000)];
    if (signal) signals.push(signal);
    const life = AbortSignal.any(signals);
    const verify = async () => {
      while (!life.aborted) {
        const state = await recover(snapshot, stored.value, initial, life, intent?.from);
        if (state !== 'lagging' || !intent || intent !== selection || intent.retries >= 2 || life.aborted) return;
        const delay = ++intent.retries === 1 ? 650 : 1800;
        await new Promise<void>(resolve => {
          const stop = () => { clearTimeout(timer); life.removeEventListener('abort', stop); resolve(); };
          const timer = setTimeout(stop, delay);
          life.addEventListener('abort', stop, { once: true });
        });
      }
    };
    void verify()
      .catch(() => { /* The local write has completed. A later observation can retry recovery. */ })
      .finally(() => { if (pending === request) pending = undefined; });
    return write;
  };
}
