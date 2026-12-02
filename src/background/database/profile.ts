import { DEFAULT_SETTINGS, normalizeSettings, type PromptDraft, type PromptTemplate, type Result, type TurnMapSettings } from '../../shared';
import { Connection } from './connection';
import { DataError, get, requireInput, validId } from './transaction';

function sameSettings(left: TurnMapSettings, right: TurnMapSettings) {
  return (Object.keys(DEFAULT_SETTINGS) as (keyof TurnMapSettings)[]).every(key => left[key] === right[key]);
}

async function settingsIn(tx: IDBTransaction) {
  return (await get<TurnMapSettings>(tx, 'profileSettings', 'settings')) ?? DEFAULT_SETTINGS;
}

function stalePrompt(): never {
  throw new DataError('ORDER_CONFLICT', 'This prompt has changed. Reload it before editing.');
}

// A re-created ID must never match an earlier editor's timestamp, even within the same millisecond.
const promptStores = ['promptTemplates', 'profileSettings'];
const promptClock = 'promptClock';

export function profile(io: Connection) {
  const getSettings = (signal?: AbortSignal) => io.read(['profileSettings'], signal, settingsIn);

  async function* watchSettings(signal: AbortSignal): AsyncGenerator<Result<TurnMapSettings>> {
    let last: TurnMapSettings | undefined;
    for await (const result of io.observe(null, signal, () => getSettings(signal))) {
      if (!result.ok) { yield result; return; }
      if (!last || !sameSettings(last, result.value)) {
        last = result.value;
        yield result;
      }
    }
  }

  return {
    getSettings, watchSettings,
    updateSettings: (patch: Partial<TurnMapSettings>, signal?: AbortSignal) =>
      io.commit(['profileSettings'], signal, async (tx, changed) => {
        const current = await settingsIn(tx);
        const next = normalizeSettings(current, patch);
        if (!next.ok) throw new DataError(next.error.code, next.error.message);
        if (!sameSettings(current, next.value)) {
          tx.objectStore('profileSettings').put(next.value, 'settings');
          changed.add(null);
        }
        return next.value;
      }),
    resetSettings: (signal?: AbortSignal) => io.commit(['profileSettings'], signal, async (tx, changed) => {
      const saved = await get<TurnMapSettings>(tx, 'profileSettings', 'settings');
      if (saved) {
        tx.objectStore('profileSettings').delete('settings');
        if (!sameSettings(saved, DEFAULT_SETTINGS)) changed.add(null);
      }
      return DEFAULT_SETTINGS;
    }),
    saveProfileTemplate: (draft: PromptDraft, signal?: AbortSignal) =>
      io.commit(promptStores, signal, async tx => {
        requireInput(draft && validId(draft.id) && validId(draft.title) && validId(draft.body) &&
          typeof draft.category === 'string' && (draft.expectedUpdatedAt === null ||
            (Number.isSafeInteger(draft.expectedUpdatedAt) && draft.expectedUpdatedAt >= 0)), 'Invalid prompt.');
        const old = await get<PromptTemplate>(tx, 'promptTemplates', draft.id);
        if ((old?.updatedAt ?? null) !== draft.expectedUpdatedAt) stalePrompt();
        const title = draft.title.trim(), category = draft.category.trim();
        if (old && old.title === title && old.body === draft.body && (old.category ?? '') === category) return old;
        const last = await get<number>(tx, 'profileSettings', promptClock);
        const now = Math.max(Date.now(), (last ?? -1) + 1, (old?.updatedAt ?? -1) + 1);
        const saved: PromptTemplate = { id: draft.id, title, category, body: draft.body, createdAt: old?.createdAt ?? now, updatedAt: now };
        tx.objectStore('promptTemplates').put(saved);
        tx.objectStore('profileSettings').put(now, promptClock);
        return saved;
      }),
    removeProfileTemplate: (id: string, expectedUpdatedAt: number, signal?: AbortSignal) =>
      io.commit(promptStores, signal, async tx => {
        requireInput(validId(id) && Number.isSafeInteger(expectedUpdatedAt) && expectedUpdatedAt >= 0, 'Invalid prompt revision.');
        const old = await get<PromptTemplate>(tx, 'promptTemplates', id);
        if (!old) return;
        if (old.updatedAt !== expectedUpdatedAt) stalePrompt();
        const last = await get<number>(tx, 'profileSettings', promptClock);
        if (old.updatedAt > (last ?? -1)) tx.objectStore('profileSettings').put(old.updatedAt, promptClock);
        tx.objectStore('promptTemplates').delete(id);
      }),
  };
}
