export const railStyles = `
.tm-rail-layer {
  --tick: light-dark(#959ba3, #777f89);
  --hot: light-dark(#606a76, #aeb7c1);
  --ink: light-dark(#2f3844, #e0e6ee);
  --paper: light-dark(#fff, #282d34);
  --border: light-dark(#dce0e5, #414850);
  --quiet: light-dark(#66717c, #adb5bf);
  --pitch: 18px;
  color-scheme: light dark;
  color: var(--ink);
  font: 13px/1.45 system-ui, sans-serif;
  direction: ltr;
}
:host-context(.dark) .tm-rail-layer[data-theme="auto"],
:host-context([data-theme="dark"]) .tm-rail-layer[data-theme="auto"],
.tm-rail-layer[data-theme="dark"] { color-scheme: dark; }
:host-context(.light) .tm-rail-layer[data-theme="auto"],
:host-context([data-theme="light"]) .tm-rail-layer[data-theme="auto"],
.tm-rail-layer[data-theme="light"] { color-scheme: light; }
.tm-rail-layer *, .tm-rail-layer *::before, .tm-rail-layer *::after { box-sizing: border-box; }
.tm-rail-layer [hidden] { display: none !important; }
.tm-rail-nav {
  position: fixed; z-index: 2147483000; top: 50%; transform: translateY(-50%);
  width: 30px; margin: 0; padding: 0; user-select: none;
}
.tm-rail-layer[data-side="right"] .tm-rail-nav { right: max(4px, env(safe-area-inset-right)); }
.tm-rail-layer[data-side="left"] .tm-rail-nav { left: max(4px, env(safe-area-inset-left)); }
.tm-rail-window {
  position: relative; overflow: hidden auto; scrollbar-width: none; overscroll-behavior: contain;
  overflow-anchor: none; height: min(calc(var(--count, 0) * var(--pitch)), 52dvh, 360px);
  outline: none; touch-action: pan-y; border-radius: 5px;
}
.tm-rail-window::-webkit-scrollbar { display: none; }
.tm-rail-window:focus-visible { outline: 1px solid var(--quiet); outline-offset: 1px; }
.tm-rail-space { position: relative; height: calc(var(--count, 0) * var(--pitch)); }
.tm-rail-option {
  position: absolute; inset-inline: 0; top: calc(var(--row) * var(--pitch)); height: var(--pitch);
  display: flex; align-items: center; justify-content: flex-end; padding-inline: 5px; cursor: pointer;
}
[data-side="left"] .tm-rail-option { justify-content: flex-start; }
.tm-rail-option::before {
  content: ''; display: block; width: 8px; height: 2px; border-radius: 3px; background: var(--tick);
  transition: width 100ms ease-out, background-color 100ms ease-out;
}
.tm-rail-option:hover::before, .tm-rail-option[data-focus]::before { width: 13px; background: var(--hot); }
.tm-rail-option[aria-current="location"]::before { width: 18px; height: 3px; background: var(--ink); }
.tm-rail-tools {
  position: absolute; top: 100%; padding-top: 4px; display: flex; gap: 2px;
  opacity: 0; visibility: hidden; pointer-events: none;
}
[data-side="right"] .tm-rail-tools { right: 0; }
[data-side="left"] .tm-rail-tools { left: 0; }
.tm-rail-nav:hover .tm-rail-tools, .tm-rail-nav:focus-within .tm-rail-tools {
  opacity: 1; visibility: visible; pointer-events: auto;
}
.tm-rail-layer button {
  font: 14px/1 system-ui, sans-serif; margin: 0; padding: 0; cursor: pointer;
  color: var(--quiet); border-radius: 6px; border: 1px solid var(--border); background: var(--paper);
}
.tm-rail-tools button { width: 25px; height: 25px; }
.tm-rail-layer button:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; }
.tm-rail-layer button:hover { color: var(--ink); }
.tm-rail-layer .tm-rail-restore { display: block; margin-inline: auto; width: 22px; height: 32px; border: 0; background: transparent; }
.tm-rail-restore::before { content: ''; display: inline-block; width: 3px; height: 15px; background: var(--tick); border-radius: 2px; }
.tm-rail-restore:hover::before, .tm-rail-restore:focus-visible::before { background: var(--ink); }
.tm-rail-preview, .tm-rail-status:not(:empty) {
  position: fixed; z-index: 2147483001; padding: 10px 13px; background: var(--paper); color: var(--ink);
  border: 1px solid var(--border); border-radius: 12px;
  box-shadow: 0 4px 18px rgb(16 24 36 / 13%); max-width: min(284px, calc(100vw - 60px));
  overflow-wrap: anywhere; text-align: start;
}
.tm-rail-preview { width: max-content; max-height: calc(100dvh - 16px); overflow: hidden; }
.tm-rail-preview-position { color: var(--quiet); font-size: 11px; font-variant-numeric: tabular-nums; margin-bottom: 3px; }
.tm-rail-preview-text { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-line; }
.tm-rail-status:empty { position: absolute; pointer-events: none; }
.tm-rail-status:not(:empty) { top: 50%; transform: translateY(-50%); }
[data-side="right"] .tm-rail-status { right: max(40px, calc(env(safe-area-inset-right) + 36px)); }
[data-side="left"] .tm-rail-status { left: max(40px, calc(env(safe-area-inset-left) + 36px)); }
@media (pointer: coarse) { .tm-rail-layer { --pitch: 26px; } .tm-rail-nav { width: 32px; } }
@media (prefers-reduced-motion: reduce) { .tm-rail-option::before { transition: none; } }
@media (forced-colors: active) {
  .tm-rail-option::before, .tm-rail-restore::before { forced-color-adjust: none; background: GrayText; }
  .tm-rail-option[aria-current="location"]::before, .tm-rail-option[data-focus]::before { background: Highlight; }
}
`;
