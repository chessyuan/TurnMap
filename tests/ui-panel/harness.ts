import { fixture } from './fixture';

declare global {
  interface Window {
    turnMapPanelTest: ReturnType<typeof fixture>;
    mountTurnMapTest(id?: string, extra?: number, legacy?: boolean): void;
  }
}

const owner = document.querySelector('#panel-host')!;
const root = owner.shadowRoot ?? owner.attachShadow({ mode: 'open' });
window.mountTurnMapTest = (id, extra, legacy) => {
  window.turnMapPanelTest?.lifetime.abort();
  window.turnMapPanelTest = fixture(root, id, extra, legacy);
};
window.mountTurnMapTest();
