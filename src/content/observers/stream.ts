import type { ConversationSnapshot, Result, TurnMapError } from '../../shared';

type Start<T> = (emit: (value: T) => void, fail: (error: TurnMapError) => void) => () => void;

/** Keep distinct windows during consumer backpressure. return() also releases a pending next(). */
export function snapshotStream(start: Start<ConversationSnapshot>): AsyncIterable<Result<ConversationSnapshot>> {
  return resultStream(start, (last, next) => {
    if (next.branchSwitch || next.branchCheck || next.messages.length !== last.messages.length || next.historyStartReached !== last.historyStartReached
      || !next.messages.every((m, i) => m.messageId === last.messages[i]!.messageId)) return undefined;
    return { ...next, placement: last.placement, ...(last.branchSwitch ? { branchSwitch: last.branchSwitch } : {}),
      ...(last.branchCheck ? { branchCheck: last.branchCheck } : {}) };
  });
}

export function resultStream<T>(start: Start<T>, combine: (last: T, next: T) => T | undefined): AsyncIterable<Result<T>> {
  type Item = Result<T>;
  return {
    [Symbol.asyncIterator](): AsyncIterableIterator<Item> {
      const queue: Item[] = [];
      const waiters: Array<(value: IteratorResult<Item>) => void> = [];
      let closed = false;
      let stop: (() => void) | undefined;
      const done = { done: true as const, value: undefined };
      function deliver(item: Item) {
        const waiter = waiters.shift();
        if (waiter) { waiter({ done: false, value: item }); return; }
        const last = queue.at(-1);
        const merged = item.ok && last?.ok ? combine(last.value, item.value) : undefined;
        if (merged !== undefined) {
          queue[queue.length - 1] = { ok: true, value: merged };
        } else queue.push(item);
      }
      function finish() {
        closed = true;
        stop?.();
        stop = undefined;
        for (const waiter of waiters.splice(0)) waiter(done);
      }
      return {
        [Symbol.asyncIterator]() { return this; },
        next() {
          if (!closed && !stop) {
            const dispose = start((snapshot) => {
              if (!closed) deliver({ ok: true, value: snapshot });
            }, (error) => {
              if (closed) return;
              if (error.code === 'ABORTED' || error.code === 'CONVERSATION_CHANGED') queue.length = 0;
              deliver({ ok: false, error });
              finish();
            });
            if (closed) dispose();
            else stop = dispose;
          }
          if (queue.length) return Promise.resolve({ done: false, value: queue.shift()! });
          if (closed) return Promise.resolve(done);
          return new Promise((resolve) => waiters.push(resolve));
        },
        return() {
          queue.length = 0;
          finish();
          return Promise.resolve(done);
        },
      };
    },
  };
}
