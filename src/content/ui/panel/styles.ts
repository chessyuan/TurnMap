export const panelStyles = `
.tm-panel-layer {
  all: initial; position: fixed; inset: 0; z-index: 2147483630; pointer-events: none;
  color-scheme: light dark; direction: ltr;
  --p-safe-edge: env(safe-area-inset-right);
  --p-bg: var(--turnmap-surface, light-dark(#fff, #282d34));
  --p-fg: var(--turnmap-text, light-dark(#2f3844, #e0e6ee));
  --p-muted: var(--turnmap-muted, light-dark(#66717c, #adb5bf));
  --p-line: var(--turnmap-border, light-dark(#dce0e5, #414850));
  --p-hover: light-dark(#f3f5f7, #333a43); --p-tone: light-dark(#e8edf1, #414b57);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--p-fg);
}
:host-context(.dark) .tm-panel-layer[data-theme="auto"], :host-context([data-theme="dark"]) .tm-panel-layer[data-theme="auto"],
.tm-panel-layer[data-theme="dark"] { color-scheme: dark; }
:host-context(.light) .tm-panel-layer[data-theme="auto"], :host-context([data-theme="light"]) .tm-panel-layer[data-theme="auto"],
.tm-panel-layer[data-theme="light"] { color-scheme: light; }
.tm-panel-layer[data-side="left"] { --p-safe-edge: env(safe-area-inset-left); }
.tm-panel-layer *, .tm-panel-layer *::after { box-sizing: border-box; }
.tm-panel-layer [hidden] { display: none !important; }
.tm-panel-layer button, .tm-panel-layer input, .tm-panel-layer select, .tm-panel-layer textarea {
  font: inherit; color: inherit; margin: 0;
}
.tm-panel-layer button { cursor: pointer; background: transparent; border: 0; padding: 4px 7px; border-radius: 6px; }
.tm-panel-layer button:hover, .tm-panel-layer button:focus-visible { background: var(--p-hover); }
.tm-panel-layer :focus-visible { outline: 2px solid var(--p-muted); outline-offset: -2px; }
.tm-panel-layer button:disabled { opacity: .45; cursor: default; }
.tm-panel-layer .tm-launch, .tm-panel-layer .tm-drawer {
  --p-gap: 12px;
  position: absolute; right: max(var(--p-gap), var(--p-safe-edge)); pointer-events: auto;
  border: 1px solid var(--p-line); background: var(--p-bg); color: var(--p-fg);
}
.tm-panel-layer[data-side="left"] :is(.tm-launch, .tm-drawer) { left: max(var(--p-gap), var(--p-safe-edge)); right: auto; }
.tm-panel-layer .tm-launch {
  bottom: max(15%, 72px); width: 34px; height: 34px; display: grid; place-items: center; border-radius: 50%;
}
.tm-panel-layer .tm-lens { width: 12px; height: 12px; border: 1.6px solid currentColor; border-radius: 50%; position: relative; color: var(--p-muted); }
.tm-panel-layer .tm-lens::after { content: ""; width: 6px; height: 1.6px; background: currentColor; position: absolute; right: -5px; bottom: -2px; transform: rotate(45deg); }
.tm-panel-layer .tm-drawer {
  top: max(64px, env(safe-area-inset-top)); width: min(370px, calc(100% - 24px));
  max-width: calc(100% - max(var(--p-gap), env(safe-area-inset-left)) - max(var(--p-gap), env(safe-area-inset-right)));
  max-height: min(660px, calc(100% - 92px)); min-height: min(222px, calc(100% - 92px));
  display: flex; flex-direction: column; overflow: hidden;
  border-radius: 12px; box-shadow: var(--turnmap-shadow, 0 4px 18px rgb(16 24 36 / 13%));
}
.tm-panel-layer .tm-head, .tm-panel-layer .tm-tools, .tm-panel-layer .tm-tabs,
.tm-panel-layer .tm-row, .tm-panel-layer .tm-actions { display: flex; align-items: center; gap: 5px; }
.tm-panel-layer .tm-head { justify-content: space-between; padding: 12px 14px 5px 16px; }
.tm-panel-layer .tm-head h2 { font: 600 15px/1.3 system-ui, sans-serif; margin: 0 auto 0 0; }
.tm-panel-layer .tm-head-action { font-size: 13px; color: var(--p-muted); min-height: 32px; }
.tm-panel-layer .tm-close { font-size: 20px; line-height: 1; min-height: 32px; min-width: 32px; }
.tm-panel-layer .tm-tabs { padding: 0 10px; border-bottom: 1px solid var(--p-line); gap: 1px; }
.tm-panel-layer .tm-tabs button { padding: 8px 10px; color: var(--p-muted); border-radius: 5px 5px 0 0; }
.tm-panel-layer .tm-tabs [aria-selected="true"] { color: var(--p-fg); box-shadow: inset 0 -2px currentColor; }
.tm-panel-layer .tm-tools { padding: 12px 12px 6px; gap: 7px; }
.tm-panel-layer input, .tm-panel-layer select, .tm-panel-layer textarea {
  background: var(--p-bg); border: 1px solid var(--p-line); border-radius: 7px; padding: 6px 8px; min-width: 0;
}
.tm-panel-layer .tm-tools input { flex: 1; }
.tm-panel-layer .tm-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 6px 10px 12px; scrollbar-width: thin; }
.tm-panel-layer ul, .tm-panel-layer ol { margin: 0; padding: 0; list-style: none; }
.tm-panel-layer .tm-branch { margin-left: 10px; padding-left: 7px; border-left: 1px solid var(--p-line); }
.tm-panel-layer .tm-row { min-height: 35px; border-radius: 6px; }
.tm-panel-layer .tm-row:has([aria-current="location"]) { background: var(--p-tone); }
.tm-panel-layer .tm-jump { text-align: left; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.tm-panel-layer .tm-meta, .tm-panel-layer .tm-empty { color: var(--p-muted); font-size: 12px; }
.tm-panel-layer .tm-meta { display: block; }
.tm-panel-layer .tm-note { white-space: pre-wrap; overflow-wrap: anywhere; padding: 2px 7px; }
.tm-panel-layer .tm-meta { overflow-wrap: anywhere; }
.tm-panel-layer .tm-actions [aria-pressed="true"] { background: var(--p-tone); box-shadow: inset 0 0 0 1px var(--p-muted); }
.tm-panel-layer .tm-empty { margin: 12px 6px; }
.tm-panel-layer .tm-icon { flex: none; width: 29px; min-height: 29px; color: var(--p-muted); }
.tm-panel-layer .tm-fold { width: 24px; padding-inline: 0; }
.tm-panel-layer .tm-fold-space { flex: none; width: 24px; }
.tm-panel-layer .tm-result { width: 100%; text-align: left; padding: 8px; overflow-wrap: anywhere; }
.tm-panel-layer mark { background: light-dark(#f4e6b2, #675823); color: inherit; border-radius: 2px; }
.tm-panel-layer .tm-form { padding: 6px; display: grid; gap: 7px; }
.tm-panel-layer .tm-form label { display: grid; gap: 3px; }
.tm-panel-layer .tm-form .tm-row label { flex: 1; min-width: 0; }
.tm-panel-layer .tm-form textarea { resize: vertical; min-height: 50px; }
.tm-panel-layer .tm-actions { flex-wrap: wrap; }
.tm-panel-layer .tm-actions button { background: var(--p-hover); }
.tm-panel-layer .tm-footer { font-size: 12px; color: var(--p-muted); padding: 0 12px; overflow-wrap: anywhere; }
.tm-panel-layer .tm-footer:not(:empty) { padding-block: 6px; border-top: 1px solid var(--p-line); }
.tm-panel-layer .tm-topic { padding: 7px 0; border-bottom: 1px solid var(--p-line); }
@media (max-width: 480px) {
  .tm-panel-layer .tm-drawer { --p-gap: 6px; width: calc(100% - 16px); top: max(48px, env(safe-area-inset-top)); max-height: min(620px, calc(100% - 78px)); }
  .tm-panel-layer input, .tm-panel-layer textarea { font-size: 16px; }
}
@media (max-height: 400px) {
  .tm-panel-layer .tm-drawer { top: 5px; max-height: calc(100% - 10px); }
  .tm-panel-layer .tm-launch { --p-gap: 42px; }
}
`;
