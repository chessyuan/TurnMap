import { DEFAULT_SETTINGS, normalizeSettings, type FeatureDataService, type TurnMapSettings } from '../../../shared';
import { action, element, field, group, notice, option, problem, report } from './controls';

type ChoiceKey = 'theme' | 'side' | 'messageRole' | 'density' | 'previewLength';
type ToggleKey = 'railVisible' | 'searchButtonVisible' | 'previewEnabled' | 'silentDirectoryRefresh';

/** The page supplies the committed initial settings and subsequent cross-window updates. */
export function mountSettings(root: HTMLElement, data: Pick<FeatureDataService, 'updateSettings'>, signal: AbortSignal) {
  const doc = root.ownerDocument;
  const status = notice(doc);
  const appearance = group(doc, '外观与布局');
  const reading = group(doc, '阅读轨道');
  const shortcuts = group(doc, '快捷键');
  const inputs = new Map<ChoiceKey | ToggleKey, HTMLSelectElement | HTMLInputElement>();
  const dirty = new Set<'openSearchShortcut' | 'openSettingsShortcut'>();
  let current: TurnMapSettings | undefined;
  let busy = false;
  let observed = 0;

  function select<K extends ChoiceKey>(parent: HTMLElement, key: K, label: string,
    choices: readonly (readonly [TurnMapSettings[K], string])[]) {
    const control = element(doc, 'select');
    for (const [value, name] of choices) control.append(option(doc, value, name));
    control.addEventListener('change', () => { void save({ [key]: control.value }); });
    inputs.set(key, control);
    parent.append(field(doc, label, control));
  }

  function toggle(parent: HTMLElement, key: ToggleKey, label: string, hint?: string) {
    const input = element(doc, 'input', 'switch');
    input.type = 'checkbox';
    input.addEventListener('change', () => { void save({ [key]: input.checked }); });
    inputs.set(key, input);
    parent.append(field(doc, label, input, hint));
  }

  select(appearance, 'theme', '主题', [['auto', '自动'], ['light', '浅色'], ['dark', '深色']]);
  select(appearance, 'side', '侧边位置', [['left', '左侧'], ['right', '右侧']]);
  select(appearance, 'messageRole', '显示消息', [['all', '用户和 AI'], ['user', '仅用户'], ['assistant', '仅 AI']]);
  toggle(appearance, 'searchButtonVisible', '显示悬浮搜索按钮');
  toggle(reading, 'railVisible', '显示轨道');
  toggle(reading, 'silentDirectoryRefresh', '静默更新导航条', '在当前标签页核对最近的消息，保留阅读位置和已展开的轮次。');
  select(reading, 'density', '刻度密度', [['compact', '紧凑'], ['standard', '标准'], ['comfortable', '宽松']]);
  const batch = element(doc, 'input', 'key-input');
  batch.type = 'number';
  batch.min = '1';
  batch.max = '100';
  batch.step = '1';
  batch.addEventListener('change', () => { void save({ directoryBatchSize: batch.valueAsNumber }); });
  reading.append(field(doc, '每批加载轮数', batch, '默认 15 轮，可设 1–100。点击刻度上方的箭头可加载更早的提问。'));
  toggle(reading, 'previewEnabled', '显示预览卡片');
  select(reading, 'previewLength', '预览内容长度', [['short', '简短'], ['standard', '标准'], ['long', '详细']]);

  const form = element(doc, 'form');
  const keys = ['openSearchShortcut', 'openSettingsShortcut'] as const;
  const shortcutInputs = new Map<typeof keys[number], HTMLInputElement>();
  const submit = action(doc, '保存快捷键', 'button primary');
  submit.type = 'submit';
  for (const key of keys) {
    const input = element(doc, 'input', 'key-input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = '已停用';
    shortcutInputs.set(key, input);
    input.addEventListener('input', () => {
      if (input.value === current?.[key]) dirty.delete(key);
      else dirty.add(key);
      submit.disabled = busy || !dirty.size;
    });
    form.append(field(doc, key === 'openSearchShortcut' ? '打开对话搜索' : '打开插件设置', input));
  }
  const actions = element(doc, 'div', 'actions');
  actions.append(submit);
  form.append(element(doc, 'p', 'help', '输入组合键，例如 Alt+Shift+F。留空可停用该快捷键。'), actions);
  shortcuts.append(form);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const patch = Object.fromEntries([...dirty].map(key => [key, shortcutInputs.get(key)!.value]));
    void save(patch, true);
  });
  root.append(appearance, reading, shortcuts, status);

  function paint() {
    batch.disabled = busy || !current;
    batch.value = String(current?.directoryBatchSize ?? DEFAULT_SETTINGS.directoryBatchSize);
    for (const [key, input] of inputs) {
      input.disabled = busy || !current || (key === 'previewLength' && !current.previewEnabled);
      if (!current) continue;
      if (input instanceof HTMLInputElement) input.checked = (current[key] ?? DEFAULT_SETTINGS[key]) === true;
      else input.value = String(current[key]);
    }
    for (const [key, input] of shortcutInputs) {
      input.disabled = busy || !current;
      if (current && !dirty.has(key)) input.value = current[key];
    }
    submit.disabled = busy || !current || !dirty.size;
  }

  async function save(patch: Partial<TurnMapSettings>, fromShortcuts = false) {
    if (signal.aborted || busy || !current || !Object.keys(patch).length) return;
    const validation = normalizeSettings(current, patch);
    if (!validation.ok) { report(status, problem(validation.error), true); paint(); return; }
    busy = true;
    report(status, '正在保存设置…');
    const atStart = observed;
    // Keep the user's selection visible while the write is in flight.
    for (const input of [...inputs.values(), ...shortcutInputs.values(), batch, submit]) input.disabled = true;
    try {
      const result = await data.updateSettings(patch, signal);
      if (signal.aborted) return;
      if (result.ok) {
        // Never rewind newer settings already delivered by the committed feed.
        if (atStart === observed) current = result.value;
        if (fromShortcuts) dirty.clear();
        report(status, '设置已保存。');
      } else report(status, problem(result.error), true);
    } catch {
      if (!signal.aborted) report(status, '无法保存设置，请重试。', true);
    } finally {
      busy = false;
      if (!signal.aborted) paint();
    }
  }
  paint();
  return (settings: TurnMapSettings) => { observed++; current = settings; if (!busy && !signal.aborted) paint(); };
}
