import { expect, it, vi } from 'vitest';
import { IndexedScroll, measuredPositions } from '../../src/content/adapters/chatgpt/seek';
import { thread, turn } from './fixture';

it('drops measurements when either the layout or the active conversation changes', () => {
  const feed = thread();
  measuredPositions(feed, 'example').set('m1', 800);
  expect(measuredPositions(feed, 'example').get('m1')).toBe(800);
  Object.defineProperty(feed, 'clientWidth', { value: 610 });
  expect(measuredPositions(feed, 'example').size).toBe(0);
  measuredPositions(feed, 'example').set('m1', 450);
  Object.defineProperty(feed, 'scrollHeight', { value: 3000 });
  expect(measuredPositions(feed, 'example').size).toBe(0);
  measuredPositions(feed, 'example').set('m1', 750);
  expect(measuredPositions(feed, 'another').size).toBe(0);
});

it.each([30, 60])('expires old positions even at unchanged dimensions after %i minutes', minutes => {
  vi.useFakeTimers();
  const feed = thread();
  measuredPositions(feed, 'example').set('m1', 700);
  vi.setSystemTime(Date.now() + minutes * 60_000);
  expect(measuredPositions(feed, 'example').has('m1')).toBe(false);
});

it('waits for a fresh window and recognizes a virtualizer recycling the same elements', () => {
  const feed = thread();
  feed.style.overflow = 'auto';
  Object.defineProperties(feed, { clientHeight: { value: 400 }, scrollHeight: { value: 10_000 } });
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400));
  const ids = Array.from({ length: 100 }, (_, i) => 'm' + i);
  let start = 0;
  const rows = [0, 1, 2].map(i => {
    const el = turn(ids[i]!, '继续');
    feed.append(el);
    const body = el.firstElementChild! as HTMLElement;
    vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() =>
      new DOMRect(0, (start + i) * 100 - feed.scrollTop, 600, 40));
    return body;
  });
  measuredPositions(feed, 'example').set('m70', 4900);
  const jump = new IndexedScroll(ids, 'm70');
  const first = jump.next(document, feed, 'example')!;
  expect(first.top).toBeLessThan(4900);
  feed.scrollTop = first.top;
  expect(jump.next(document, feed, 'example')).toBeUndefined();
  start = 47;
  rows.forEach((row, i) => { row.dataset.messageId = ids[start + i]!; });
  const next = jump.next(document, feed, 'example');
  expect(next?.top).toBeGreaterThan(6800);
  expect(next?.top).toBeLessThan(7000);
});
