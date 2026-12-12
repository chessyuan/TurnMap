// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings, type FeatureDataService, type TurnMapSettings } from '../../../src/shared';
import { mountSettings } from '../../../src/content/ui/settings';
import { pageTarget } from '../../../src/options/app';

afterEach(() => document.body.replaceChildren());

it('defaults legacy settings to a visible search button and saves its toggle independently', async () => {
  const { searchButtonVisible: _old, ...oldSettings } = DEFAULT_SETTINGS;
  const legacy = { ...oldSettings, railVisible: false };
  const update = vi.fn<FeatureDataService['updateSettings']>(async patch => normalizeSettings(legacy as TurnMapSettings, patch));
  const ctrl = new AbortController();
  const notify = mountSettings(document.body, { updateSettings: update }, ctrl.signal);
  // A v0.2 service may replay the persisted record without the newer field.
  notify(legacy as TurnMapSettings);
  const toggle = document.querySelector<HTMLInputElement>('[aria-label="显示悬浮搜索按钮"]')!;
  expect(toggle.checked).toBe(true);
  expect(document.querySelector<HTMLInputElement>('[aria-label="显示轨道"]')!.checked).toBe(false);
  toggle.click();
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(update).toHaveBeenCalledExactlyOnceWith({ searchButtonVisible: false }, ctrl.signal);
  expect(toggle.checked).toBe(false);
  expect(document.querySelector<HTMLInputElement>('[aria-label="显示轨道"]')!.checked).toBe(false);
  ctrl.abort();
});

it('allows silent refresh to be disabled without hiding the rail', async () => {
  let stored = DEFAULT_SETTINGS;
  const ctrl = new AbortController();
  const notify = mountSettings(document.body, { async updateSettings(patch) {
    const result = normalizeSettings(stored, patch);
    if (result.ok) stored = result.value;
    return result;
  } }, ctrl.signal);
  notify(stored);
  const refresh = document.querySelector<HTMLInputElement>('[aria-label="静默更新导航条"]');
  expect(refresh?.checked).toBe(true);
  refresh!.click();
  await vi.waitFor(() => expect(refresh!.disabled).toBe(false));
  expect(stored).toMatchObject({ silentDirectoryRefresh: false, railVisible: true });
  ctrl.abort();
});

it('writes a single preference, observes cross-window changes and validates shortcut pairs', async () => {
  let stored = DEFAULT_SETTINGS;
  const update = vi.fn<FeatureDataService['updateSettings']>(async patch => {
    const result = normalizeSettings(stored, patch);
    if (result.ok) stored = result.value;
    return result;
  });
  const ctrl = new AbortController();
  const notify = mountSettings(document.body, { updateSettings: update }, ctrl.signal);
  const select = document.querySelector<HTMLSelectElement>('[aria-label="主题"]')!;
  expect(select.disabled).toBe(true);
  notify(stored);
  select.value = 'dark';
  select.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(select.disabled).toBe(false));
  expect(update).toHaveBeenCalledWith({ theme: 'dark' }, ctrl.signal);
  expect(stored.theme).toBe('dark');
  const preview = document.querySelector<HTMLSelectElement>('[aria-label="预览内容长度"]')!;
  notify({ ...stored, previewEnabled: false, side: 'left' });
  expect(preview.disabled).toBe(true);
  expect(document.querySelector<HTMLSelectElement>('[aria-label="侧边位置"]')!.value).toBe('left');
  const shortcut = document.querySelector<HTMLInputElement>('[aria-label="打开对话搜索"]')!;
  const submit = document.querySelector<HTMLButtonElement>('button[type=submit]')!;
  shortcut.value = stored.openSettingsShortcut;
  shortcut.dispatchEvent(new Event('input'));
  submit.click();
  expect(update).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('两个操作需要不同的快捷键');
  shortcut.value = 'control+alt+9';
  shortcut.dispatchEvent(new Event('input'));
  submit.click();
  await vi.waitFor(() => expect(shortcut.value).toBe('Ctrl+Alt+9'));
  expect(update).toHaveBeenLastCalledWith({ openSearchShortcut: 'control+alt+9' }, ctrl.signal);
  shortcut.value = '';
  shortcut.dispatchEvent(new Event('input'));
  submit.click();
  await vi.waitFor(() => expect(stored.openSearchShortcut).toBe(''));
  ctrl.abort();
});

it('preserves edited text and a newer observed preference when an older write resolves', async () => {
  let resolve!: (result: { ok: true; value: TurnMapSettings }) => void;
  const ctrl = new AbortController();
  const notify = mountSettings(document.body, { updateSettings: () => new Promise(done => { resolve = done; }) }, ctrl.signal);
  notify(DEFAULT_SETTINGS);
  const shortcut = document.querySelector<HTMLInputElement>('[aria-label="打开对话搜索"]')!;
  shortcut.value = 'Alt+8';
  shortcut.dispatchEvent(new Event('input'));
  const theme = document.querySelector<HTMLSelectElement>('[aria-label="主题"]')!;
  theme.value = 'dark';
  theme.dispatchEvent(new Event('change'));
  notify({ ...DEFAULT_SETTINGS, theme: 'light' });
  resolve({ ok: true, value: { ...DEFAULT_SETTINGS, theme: 'dark' } });
  await vi.waitFor(() => expect(theme.value).toBe('light'));
  expect(shortcut.value).toBe('Alt+8');
  ctrl.abort();
});

it('replaces the previous confirmation while a subsequent preference write is pending', async () => {
  const first = { ...DEFAULT_SETTINGS, theme: 'dark' } as const;
  let finish!: (result: { ok: true; value: TurnMapSettings }) => void;
  const update = vi.fn<FeatureDataService['updateSettings']>()
    .mockResolvedValueOnce({ ok: true, value: first }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const ctrl = new AbortController();
  mountSettings(document.body, { updateSettings: update }, ctrl.signal)(DEFAULT_SETTINGS);
  const theme = document.querySelector<HTMLSelectElement>('[aria-label="主题"]')!;
  theme.value = 'dark'; theme.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(document.querySelector('[role=status]')!.textContent).toBe('设置已保存。'));
  theme.value = 'light'; theme.dispatchEvent(new Event('change'));
  expect(document.querySelector('[role=status]')!.textContent).toBe('正在保存设置…');
  finish({ ok: true, value: { ...first, theme: 'light' } });
  await vi.waitFor(() => expect(document.querySelector('[role=status]')!.textContent).toBe('设置已保存。'));
  ctrl.abort();
});

it('parses a launch fragment as plain text and drops unknown roles and sections', () => {
  expect(pageTarget('#section=export&conversation=x&q=a%26b&role=assistant')).toEqual({
    section: 'export', context: { conversationId: 'x', query: 'a&b', role: 'assistant' },
  });
  expect(pageTarget('#section=constructor&role=system&conversation=')).toEqual({ section: 'settings', context: {} });
});
