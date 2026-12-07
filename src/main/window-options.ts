import type { BrowserWindowConstructorOptions } from 'electron';

export function createWindowOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    width: 1440, height: 900, minWidth: 1024, minHeight: 680,
    backgroundColor: '#090a0c', titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#090a0c', symbolColor: '#eef1f5', height: 40 },
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
  };
}
