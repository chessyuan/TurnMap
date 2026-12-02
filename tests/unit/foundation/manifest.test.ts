import { describe, expect, it } from 'vitest';
import manifest from '../../../manifest.json';
import project from '../../../package.json';

describe('extension manifest', () => {
  it('declares the packaged service worker and project version', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe(project.version);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.options_ui).toEqual({ page: 'options.html', open_in_tab: true });
    expect(manifest.action.default_title).toContain('设置');
  });

  it('injects only into the ChatGPT top-level page in an isolated world', () => {
    expect(manifest.content_scripts).toEqual([{
      matches: ['https://chatgpt.com/*'],
      js: ['content.js'],
      run_at: 'document_idle',
      world: 'ISOLATED',
      all_frames: false,
    }]);
    expect(manifest).not.toHaveProperty('permissions');
    expect(manifest).not.toHaveProperty('host_permissions');
  });
});
