import { readFileSync } from 'node:fs';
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

  it('provides transparent PNGs at the declared toolbar and extension sizes', () => {
    expect(Object.keys(manifest.icons).map(Number)).toEqual([16, 20, 24, 32, 48, 128]);
    expect(Object.keys(manifest.action.default_icon).map(Number)).toEqual([16, 20, 24, 32, 48]);
    expect(manifest.icons).toMatchObject(manifest.action.default_icon);
    for (const [size, path] of Object.entries(manifest.icons)) {
      const png = readFileSync(new URL('../../../' + path, import.meta.url));
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Number(size), Number(size)]);
      expect(png[25]).toBe(6); // PNG color type 6 has RGB and alpha channels.
    }
  });
});
