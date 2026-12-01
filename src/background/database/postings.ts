import { fuzzyEligible } from '../../shared/search/match';
import { request } from './transaction';

/** The index stores at most three UTF-16 units per key, including the trailing short suffixes. */
function gramRange(id: string, field: string, piece: string) {
  const prefix = field + piece;
  if (piece.length >= 3) return IDBKeyRange.only([id, prefix]);
  let end = prefix.length - 1;
  while (end >= 0 && prefix.charCodeAt(end) === 0xffff) end--;
  const upper = end < 0 ? [id, []] : [id, prefix.slice(0, end) + String.fromCharCode(prefix.charCodeAt(end) + 1)];
  return IDBKeyRange.bound([id, prefix], upper, false, true);
}

async function bestPosting(index: IDBIndex, id: string, field: string, piece: string) {
  const grams = new Set([0, Math.max(0, (piece.length - 3) >> 1), Math.max(0, piece.length - 3)]
    .map((i) => piece.slice(i, i + 3)));
  const ranges = [...grams].map((gram) => gramRange(id, field, gram));
  // Count a bounded sample; only materialize primary keys from the most selective posting.
  const counted = await Promise.all(ranges.map(async (range) => ({ range, count: await request(index.count(range)) })));
  return counted.reduce((a, b) => a.count <= b.count ? a : b);
}

export async function candidates(index: IDBIndex, id: string, field: string, terms: string[], fuzzy: boolean) {
  const plans = await Promise.all(terms.map(async (term) => {
    let pieces = [term];
    if (fuzzy && fuzzyEligible(term)) {
      // One insertion, deletion or substitution leaves at least one disjoint half intact.
      const chars = Array.from(term), mid = Math.floor(chars.length / 2);
      pieces = [chars.slice(0, mid).join(''), chars.slice(mid).join('')];
    }
    const postings = await Promise.all(pieces.map((part) => bestPosting(index, id, field, part)));
    return { postings, cost: postings.reduce((n, p) => n + p.count, 0) };
  }));
  plans.sort((a, b) => a.cost - b.cost);
  const cheapest = plans[0]!.cost;
  if (!cheapest) return [];
  // Common terms are verified against the selective candidates without loading huge key lists.
  const sets = await Promise.all(plans.filter((plan) => plan.cost <= cheapest * 4).map(async ({ postings }) => {
    const lists = await Promise.all(postings.filter((p) => p.count).map((p) => request(index.getAllKeys(p.range))));
    const ids = new Set<string>();
    for (const keys of lists) for (const key of keys) ids.add(Array.isArray(key) ? String(key[1]) : String(key));
    return ids;
  }));
  sets.sort((a, b) => a.size - b.size);
  const [first, ...rest] = sets;
  return [...first!].filter((key) => rest.every((set) => set.has(key)));
}
