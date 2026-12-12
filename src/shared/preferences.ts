import type { TurnMapSettings } from './features';
import type { Result } from './result';

export const DEFAULT_SETTINGS: TurnMapSettings = Object.freeze({
  theme: 'auto', side: 'right', messageRole: 'all', railVisible: true, searchButtonVisible: true,
  density: 'standard', previewEnabled: true, previewLength: 'standard', directoryBatchSize: 15, silentDirectoryRefresh: true,
  openSearchShortcut: 'Alt+Shift+F', openSettingsShortcut: 'Alt+Shift+O',
});

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const choices = {
  theme: ['auto', 'light', 'dark'], side: ['left', 'right'], messageRole: ['all', 'user', 'assistant'],
  density: ['compact', 'standard', 'comfortable'], previewLength: ['short', 'standard', 'long'],
} as const;

export function normalizeShortcut(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value.trim()) return '';
  const parts = value.trim().split('+').map(part => part.trim().toLowerCase());
  const key = parts.pop();
  if (!key || !/^[a-z0-9]$/.test(key)) return null;
  const aliases: Record<string, string> = { control: 'ctrl', command: 'meta', cmd: 'meta', option: 'alt' };
  const selected = new Set(parts.map(part => Object.hasOwn(aliases, part) ? aliases[part]! : part));
  const ordered = modifiers.filter(modifier => selected.has(modifier.toLowerCase()));
  if (!ordered.some(modifier => modifier !== 'Shift') || ordered.length !== parts.length || ordered.length !== selected.size) return null;
  return [...ordered, key.toUpperCase()].join('+');
}

export function normalizeSettings(current: TurnMapSettings, patch: Partial<TurnMapSettings>): Result<TurnMapSettings> {
  const invalid = (message: string): Result<TurnMapSettings> => ({ ok: false, error: { code: 'INVALID_INPUT', message } });
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
    Object.keys(patch).some(key => !Object.hasOwn(DEFAULT_SETTINGS, key))) return invalid('设置字段无效。');
  const next = { ...DEFAULT_SETTINGS, ...current, ...patch };
  if (!Number.isInteger(next.directoryBatchSize) || next.directoryBatchSize < 1 || next.directoryBatchSize > 100) {
    return invalid('每批加载轮数请输入 1 到 100 之间的整数。');
  }
  for (const key of Object.keys(choices) as (keyof typeof choices)[]) {
    if (!(choices[key] as readonly string[]).includes(next[key])) return invalid('设置选项无效。');
  }
  if (typeof next.railVisible !== 'boolean' || typeof next.searchButtonVisible !== 'boolean' ||
    typeof next.previewEnabled !== 'boolean' || typeof next.silentDirectoryRefresh !== 'boolean') return invalid('开关值无效。');
  const search = normalizeShortcut(next.openSearchShortcut);
  const settings = normalizeShortcut(next.openSettingsShortcut);
  if (search === null || settings === null) return invalid('快捷键需要 Ctrl、Alt 或 Meta 搭配字母或数字，可附加 Shift。');
  if (search && search === settings) return invalid('两个操作需要不同的快捷键。');
  return { ok: true, value: { ...next, openSearchShortcut: search, openSettingsShortcut: settings } };
}
