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
.tm-rail-layer[data-density="compact"] { --pitch: 14px; }
.tm-rail-layer[data-density="comfortable"] { --pitch: 24px; }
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
.tm-rail-older {
  width: 100%; height: 24px; padding: 0; display: grid; place-content: center; border: 0;
  border-radius: 5px; background: transparent; color: var(--quiet); font: 17px/1 system-ui; cursor: pointer;
}
.tm-rail-older:hover, .tm-rail-older:focus-visible { background: var(--paper); color: var(--ink); }
.tm-rail-older:disabled { opacity: .55; cursor: progress; }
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
.tm-rail-preview, .tm-rail-status:not(:empty) {
  position: fixed; z-index: 2147483001; padding: 10px 13px; background: var(--paper); color: var(--ink);
  border: 1px solid var(--border); border-radius: 12px;
  box-shadow: 0 4px 18px rgb(16 24 36 / 13%); max-width: min(284px, calc(100vw - 60px));
  overflow-wrap: anywhere; text-align: start;
}
.tm-rail-preview { width: max-content; max-height: calc(100dvh - 16px); overflow: hidden; }
.tm-rail-preview-position { color: var(--quiet); font-size: 11px; font-variant-numeric: tabular-nums; margin-bottom: 3px; }
.tm-rail-preview-text { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-line; }
.tm-rail-preview[data-length="short"] .tm-rail-preview-text { -webkit-line-clamp: 2; }
.tm-rail-preview[data-length="long"] .tm-rail-preview-text { -webkit-line-clamp: 7; }
.tm-rail-status:empty { position: absolute; pointer-events: none; }
.tm-rail-status:not(:empty) { top: 50%; transform: translateY(-50%); }
.tm-rail-status a { color: inherit; text-decoration: underline; pointer-events: auto; }
[data-side="right"] .tm-rail-status { right: max(40px, calc(env(safe-area-inset-right) + 36px)); }
[data-side="left"] .tm-rail-status { left: max(40px, calc(env(safe-area-inset-left) + 36px)); }
@media (pointer: coarse) {
  .tm-rail-layer { --pitch: 26px; }
  .tm-rail-layer[data-density="compact"] { --pitch: 24px; }
  .tm-rail-layer[data-density="comfortable"] { --pitch: 34px; }
  .tm-rail-nav { width: 32px; }
}
@media (prefers-reduced-motion: reduce) { .tm-rail-option::before { transition: none; } }
@media (forced-colors: active) {
  .tm-rail-option::before { forced-color-adjust: none; background: GrayText; }
  .tm-rail-option[aria-current="location"]::before, .tm-rail-option[data-focus]::before { background: Highlight; }
}
`;
