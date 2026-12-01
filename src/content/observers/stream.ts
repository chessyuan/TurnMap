import type { ConversationSnapshot, Result, TurnMapError } from '../../shared';

type Item = Result<ConversationSnapshot>;
type Start = (emit: (snapshot: ConversationSnapshot) => void, fail: (error: TurnMapError) => void) => () => void;

/** Keep distinct windows during consumer backpressure. return() also releases a pending next(). */
export function snapshotStream(start: Start): AsyncIterable<Item> {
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
        if (item.ok && last?.ok && item.value.messages.length === last.value.messages.length
          && item.value.historyStartReached === last.value.historyStartReached
          && item.value.messages.every((m, i) => m.messageId === last.value.messages[i]!.messageId)) {
          // The first delivery of a disjoint window must retain its original insertion anchor.
          queue[queue.length - 1] = { ok: true, value: { ...item.value, placement: last.value.placement } };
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
