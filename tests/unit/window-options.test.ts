import { describe, expect, it } from 'vitest';
import { createWindowOptions } from '../../src/main/window-options';

describe('createWindowOptions', () => {
  it('locks the renderer and the supported dimensions', () => {
    const options = createWindowOptions('/app/preload.js');
    expect(options.width).toBe(1440);
    expect(options.height).toBe(900);
    expect(options.minWidth).toBe(1024);
    expect(options.minHeight).toBe(680);
    expect(options.titleBarStyle).toBe('hidden');
    expect(options.titleBarOverlay).toBeTruthy();
    expect(options.webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: '/app/preload.js',
    });
  });
});
